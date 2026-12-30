"""Read per-dispatch model facts from the host transcript and DSH's native session log."""
# AGY_MONITOR_RUN_MODELS_PATCH
import json
import os
import re
import uuid
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from codex_paths import dsh_home
from mcp_input import continuation_id, decode_object, unpack_native

try:
    from compression import zstd
except ImportError:
    try:
        from backports import zstd
    except ImportError:
        try:
            import zstandard as zstd
        except ImportError:
            zstd = None


EFFORT = re.compile(r"(?:-(?:tiered-)?|\s+\()(none|off|minimal|low|medium|high|xhigh|max|ultra|persistent|auto)\)?$", re.I)

# Built-in model catalog shipped by @deepseek-ai/dsh-llm-deepseek.
DSH_MODEL_NAMES = {"deepseek-flash": "DeepSeek-V4.1-Flash", "deepseek-v4-pro": "DeepSeek-V4-Pro"}


def split_model(model, effort=None):
    if not isinstance(model, str) or not model:
        return "", ""
    match = EFFORT.search(model)
    level = effort if isinstance(effort, str) else ""
    if match:
        level = level or match.group(1).lower()
        model = model[:match.start()]
    return model, level


def signature(path):
    try:
        st = path.stat()
        return st.st_size, st.st_mtime_ns
    except OSError:
        return None


_DISPATCH_TOOLS = ("open_codex_monitor", "open_codex_monitor_batch", "continue_monitor_dispatch",
                   "steer_monitor_dispatch", "reply_to_monitor_question")
_MATCH_WINDOW_MS = 15_000


def _text(value):
    """Compact transcripts also JSON-quote individual string arguments."""
    if not isinstance(value, str):
        return ""
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] == '"':
        value = value[1:-1].strip()
    return value


def _logged_arguments(value):
    # The compact log can end mid-message. Keep complete fields before that
    # string (notably the parent), never infer a key from the message itself.
    if isinstance(value, str) and re.search(r"\n<truncated \d+ bytes>$", value):
        prefix = value.rsplit("\n<truncated ", 1)[0]
        try:
            return decode_object(prefix)
        except json.JSONDecodeError as exc:
            if prefix[exc.pos:exc.pos + 1] != '"' or not prefix[:exc.pos].rstrip().endswith(":"):
                raise
            return decode_object(prefix[:exc.pos] + "null}")
    return decode_object(value)


def _dispatch_keys(call, conversation=""):
    """Return (child IDs, parent ID), allowing a server-generated child ID."""
    if not isinstance(call, dict):
        return None
    name = _text(call.get("name"))
    try:
        args = decode_object(call.get("args"))
        if name == "call_mcp_tool":
            server = _text(args.get("ServerName")).replace("_", "-")
            if not any(alias in server for alias in ("agx-monitor", "codex-monitor")):
                return None
            name = _text(args.get("ToolName"))
            if name not in _DISPATCH_TOOLS:
                return None
            args = _logged_arguments(args.get("Arguments"))
        else:
            name = next((tool for tool in _DISPATCH_TOOLS
                         if name == tool or name.endswith("_" + tool)), None)
            if not name:
                return None
            if "Arguments" in args:
                envelope = {k: v for k, v in args.items() if k != "toolSummary"}
                envelope["Arguments"] = _logged_arguments(envelope["Arguments"])
                args = unpack_native(envelope)
    except (ValueError, RecursionError):
        return None

    did = _text(args.get("dispatch_id"))
    if name == "open_codex_monitor_batch":
        items = args.get("tasks")
        if not isinstance(items, list) or len(items) > 50:
            return None
        ids = tuple(_text(t["dispatch_id"]) for t in items if isinstance(t, dict)
                    and t.get("prompt") and _text(t.get("dispatch_id")))
        return (ids, "") if ids else None
    if name == "open_codex_monitor":
        return ((did,) if did else (), "") if _text(args.get("prompt")) else None
    if name == "continue_monitor_dispatch":
        parent = _text(args.get("parent_dispatch_id"))
        if not parent or did == parent or _text(args.get("origin")) == "panel":
            return None
        if not did and args.get("reply"):
            import dsh_alerts
            try:
                alerts = dsh_alerts.options(args.get("receipt_policy"), args.get("notify_mode"))
                did = continuation_id({"conversation_id": conversation, **args}, alerts)
            except (ValueError, TypeError, RecursionError):
                return None
        return ((did,) if did else (), parent)

    # For steers and question replies, dispatch_id identifies the *parent*.
    # Derive the child exactly as routing.submit_steer / _continue_reply do.
    kind = "steer" if name == "steer_monitor_dispatch" else "reply"
    key = _text(args.get(kind + "_id"))
    if not key:
        return (), did
    child = uuid.uuid5(uuid.NAMESPACE_URL, f"antigravity-monitor/{kind}/{key}")
    return (f"{kind}-{child.hex}",), did


def _dispatch_ids(call, conversation=""):
    keys = _dispatch_keys(call, conversation)
    return keys[0] if keys else ()


def _dispatch_id(call):
    return next(iter(_dispatch_ids(call)), None)


@lru_cache(maxsize=24)
def _transcript(path, stamp):
    found, calls = {}, []
    try:
        with path.open(encoding="utf-8") as stream:
            for line in stream:
                if not any(tool in line for tool in _DISPATCH_TOOLS):
                    continue
                try:
                    rec = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(rec, dict) or not isinstance(rec.get("tool_calls"), list):
                    continue
                label = split_model(rec.get("model"), rec.get("reasoning_effort"))
                if not label[0]:
                    continue
                try:
                    ts = datetime.fromisoformat(rec["created_at"].replace("Z", "+00:00")).timestamp() * 1000
                except (ValueError, KeyError, AttributeError, OSError, OverflowError):
                    ts = None
                for call in rec["tool_calls"]:
                    keys = _dispatch_keys(call, path.parents[2].name)
                    if keys is None:
                        continue
                    ids, parent = keys
                    for did in ids:
                        found.setdefault(did, []).append((ts, label))
                    if ts is not None:
                        calls.append((ts, parent, label))
    except (OSError, UnicodeError):
        pass
    return found, calls


def transcript_paths(cid):
    if not re.fullmatch(r"[\w.-]+", cid) or cid in (".", ".."):
        return ()
    return tuple(root / cid / ".system_generated/logs" / filename for root in brain_roots()
                 for filename in ("transcript_full.jsonl", "transcript.jsonl"))


def brain_roots():
    base = Path.home() / ".gemini"
    return base / "antigravity/brain", base / "antigravity-cli/brain"


def dispatcher(job):
    created = job["created"]
    parent = job["parent_dispatch_id"] if "parent_dispatch_id" in job.keys() else None
    nearest = None
    for path in transcript_paths(job["conversation"]):
        stamp = signature(path)
        if not stamp:
            continue
        found, calls = _transcript(path, stamp)
        matches = found.get(job["id"])
        if matches:
            return min(matches, key=lambda item: abs(item[0] - created) if item[0] is not None else float("inf"))[1]
        # A nearby call must never mask an exact ID in a later transcript.
        for ts, target, label in calls:
            if parent and target and target != parent:
                continue
            delta = abs(ts - created)
            rank = (bool(parent and not target), delta)
            if delta <= _MATCH_WINDOW_MS and (nearest is None or rank < nearest[0]):
                nearest = rank, label
    return nearest[1] if nearest else ("", "")


@lru_cache(maxsize=64)
def _dsh_turns(path, stamp):
    """Associate request headers with native turns, including an inherited header on resume."""
    turns = []
    model = effort = display = provider = ""
    fresh = False
    try:
        opener = zstd.open if path.suffix == ".zstd" else open
        with opener(path, "rt", encoding="utf-8") as stream:
            for line in stream:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(rec, dict):
                    continue
                kind = rec.get("type")
                data = rec.get("data")
                if kind == "turn/start" and isinstance(rec.get("time"), (int, float)):
                    turns.append([rec["time"], model, effort, display, None, bool(model and not fresh)])
                    fresh = False
                elif kind in ("request/header", "model/selection") and isinstance(data, dict):
                    header = data.get("header") if kind == "request/header" else {"config": data}
                    config = header.get("config") if isinstance(header, dict) else None
                    if not isinstance(config, dict):
                        continue
                    provider = config.get("provider", "")
                    model, effort = config.get("model", ""), config.get("reasoningEffort", "")
                    display = config.get("modelDisplayName") or (
                        DSH_MODEL_NAMES.get(model, "") if config.get("provider") in ("deepseek-official", "deepseek-account") else "")
                    # A selection between turns belongs to the following request.
                    # A request header is authoritative for the current turn.
                    if kind == "model/selection" or not turns:
                        fresh = True
                    else:
                        turns[-1][1:4] = [model, effort, display]
                        turns[-1][5] = fresh = False
                elif kind == "request/context" and turns and isinstance(data, dict):
                    active = data.get("model") or model
                    if active != model or data.get("provider", provider) != provider:
                        model, provider = active, data.get("provider", "")
                        effort = display = ""
                        turns[-1][5] = False
                    if data.get("reasoningEffort"):
                        effort = data["reasoningEffort"]
                        turns[-1][5] = False
                    turns[-1][1:4] = [model, effort, display]
                elif kind == "assistant/message" and turns and isinstance(data, dict):
                    usage = data.get("usage")
                    if not isinstance(usage, dict):
                        continue
                    cached = usage.get("cacheReadTokens")
                    counts = [usage.get("inputTokens"), usage.get("outputTokens"), usage.get("cacheWriteTokens", 0)]
                    if not all(type(n) is int and n >= 0 for n in counts):
                        continue
                    uncached, output, written = counts
                    cache_known = type(cached) is int and cached >= 0
                    # DSH stores uncached input separately from cache reads and writes.
                    input_total = uncached + (cached if cache_known else 0) + written
                    total = usage.get("totalTokens", input_total + output)
                    if type(total) is not int or total < 0:
                        continue
                    if not cache_known and total >= input_total + output:
                        input_total = total - output
                    if turns[-1][4] is None:
                        turns[-1][4] = {"scope": "turn", "input": 0, "cached": 0, "output": 0, "total": 0}
                    accumulated = turns[-1][4]
                    if not cache_known:
                        accumulated.pop("cached", None)
                    elif "cached" in accumulated:
                        accumulated["cached"] += cached
                    for key, value in (("input", input_total), ("output", output), ("total", total)):
                        accumulated[key] += value
    except (OSError, EOFError, UnicodeError, KeyError, TypeError, AttributeError, ValueError, getattr(zstd, "ZstdError", OSError)):
        pass  # An active session may still be writing its last frame.
    return turns


def dsh_sessions():
    """Keep the Windows extended path local to log I/O, never pass it to DSH."""
    root = dsh_home() / "sessions"
    if os.name != "nt":
        return root
    name = str(root)
    if name.startswith(("\\\\?\\", "\\\\.\\")):
        return root
    if name.startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + name[2:])
    return Path("\\\\?\\" + name) if root.is_absolute() else root


def dsh_paths(sid):
    if not isinstance(sid, str) or not re.fullmatch(r"session-[\w-]+", sid):
        return ()
    return sorted(dsh_sessions().glob(f"*/{sid}/session.v*.jsonl*"), reverse=True)


def dsh(job, trace):
    return dsh_details(job, trace)[:4]


def dsh_details(job, trace):
    for path in dsh_paths(trace.get("session_id")):
        if path.suffix not in (".jsonl", ".zstd") or (path.suffix == ".zstd" and zstd is None):
            continue
        turns = _dsh_turns(path, signature(path))
        if not job["started"]:
            continue
        end = job["ended_ms"] if "ended_ms" in job.keys() else None
        matches = [row for row in turns if row[0] >= job["started"] and
                   (job["status"] == "running" or row[0] <= (end or job["updated"]))]
        if not matches:
            continue
        _, model, effort, display, usage, inherited = matches[0]
        if trace.get("goal"):
            # Count automatic rounds in this dispatch, excluding later resumes.
            counts = [row[4] for row in matches if row[4] is not None]
            if counts:
                usage = {"scope": "turn", **{
                    key: sum(item[key] for item in counts) for key in ("input", "cached", "output", "total")
                    if all(key in item for item in counts)}}
        return (*tuple(v if isinstance(v, str) else "" for v in (model, effort, display)), usage, inherited)
    return "", "", "", None, False


def labels(job, trace):
    model, effort = trace.get("dispatcher_model", ""), trace.get("dispatcher_effort", "")
    if not model or not effort:
        logged_model, logged_effort = dispatcher(job)
        model, effort = logged_model or model, logged_effort or effort
    result = {"dispatcher_model": model, "dispatcher_effort": effort}
    if job["executor"] == "dsh":
        model, effort = trace.get("model", ""), trace.get("effort", "")
        display = trace.get("model_display", "")
        logged_model, logged_effort, logged_display, usage, inherited = dsh_details(job, trace)
        if logged_model and not (inherited and model and not trace.get("model_inherited")):
            if logged_model != model or trace.get("model_inherited"):
                effort = display = ""
            model, effort = logged_model, logged_effort or effort
            display = logged_display or display
            if inherited:
                result["model_inherited"] = True
        elif trace.get("model_inherited"):
            result["model_inherited"] = True
        if usage is not None:
            result["tokens"] = usage
        result.update(model=model, model_display=display, effort=effort)
    return {key: value for key, value in result.items() if value}
