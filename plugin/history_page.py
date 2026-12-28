"""One ordered directory for the history menu, chat cards and pinned detail."""
from collections import Counter, OrderedDict
from copy import deepcopy
import hashlib
import json
from threading import Lock
import time

import routing
from monitor_language import active_language


def row_key(row):
    return row.get("executor") or "codex", row.get("conversation_id") or "", row["session_id"]


def native_rows(sessions, format_time):
    """Join registered Codex rounds even before their rollout becomes readable.

    In all-history mode split multi-owner rollouts on the owning turn. A
    dispatch-less local turn must not be attached to a different chat's row.
    """
    groups = {}
    output = []
    for row in sessions:
        if row.get("executor") == "dsh":
            output.append(row)
            continue
        for turn in row["turns"]:
            owner = turn.get("conversation_id") or ""
            sid = turn.get("native_session_id") or row["session_id"]
            groups.setdefault((owner, sid), []).append((row, turn))
    for (owner, sid), records in groups.items():
        row = records[-1][0]
        if len(records) == len(row["turns"]) and all(source is row for source, _ in records):
            row["session_id"] = sid
            output.append(row)
            continue
        records.sort(key=lambda pair: pair[1].get("started_ms") or 0)
        row, last = records[-1]
        turns = [t for _, t in records]
        updated = max(max(t.get("last_event_ms") or 0,
                          (t.get("started_ms") or 0) + (t.get("duration_s") or 0)*1000) for t in turns)
        merged = dict(row, session_id=sid, turns=turns, conversation_id=owner, status=last["status"],
                      dispatch_ids=[t["dispatch_id"] for t in turns if t.get("dispatch_id")],
                      updated_ms=updated, updated_fmt=format_time(updated), tokens_used=0)
        for t in turns:
            if (t.get("tokens") or {}).get("scope") == "session":
                t["tokens"] = None
        output.append(merged)
    return output


def order(row):
    running = row["status"] == "running"
    stamp = 0 if running else row.get("updated_ms") or 0
    for turn in row["turns"]:
        start = turn.get("started_ms") or 0
        if running:
            if turn.get("status") == "running":
                stamp = max(stamp, start)
            if turn.get("dsh_external_running"):
                stamp = max(stamp, turn.get("dsh_external_started_ms") or start)
        else:
            stamp = max(stamp, turn.get("last_event_ms") or 0, start + (turn.get("duration_s") or 0)*1000)
            for event in turn.get("dsh_external", ()):
                stamp = max(stamp, event.get("updated") or event.get("time") or 0)
    return not running, -stamp, row_key(row)


def summary(row, *, minimal=False):
    """Keep row identities and live controls. Load text and logs on selection."""
    first, last = row["turns"][0], row["turns"][-1]
    fields = ("turn_id", "dispatch_id", "conversation_id", "executor", "started_ms", "started_fmt",
              "duration_s", "status", "last_event_ms", "model", "model_display", "effort",
              "workspace_kind", "receipt_policy", "session_owner", "owner_revision", "cmd_count",
              "dsh_external_running", "dsh_external_started_ms", "awaiting_user", "native_session_id",
              "worker_running", "cancel_token", "dsh_schedule_token", "stop_state")
    turn = {k: last[k] for k in fields if k in last}
    turn.update(prompt=last.get("prompt", "")[:180], final_message=last.get("final_message", "")[:180],
                events=[], files=[])
    data = dict(row, _order=order(row), turns=[turn], history_preview=True, turn_count=row.get("turn_count", len(row["turns"])),
                first_started_ms=row.get("first_started_ms", first.get("started_ms")),
                first_prompt=row.get("first_prompt", first.get("prompt", "")[:180]))
    if minimal:
        for field in ("project_key", "project_root", "dsh_workspace"):
            data.pop(field, None)
        for field in ("project", "model", "display_title"):
            if field in data:
                data[field] = data[field][:100]
        data["cwd"] = ""
        data["dispatch_ids"] = data.get("dispatch_ids", [])[-1:]
    return data


_lock = Lock()
_catalogs = OrderedDict()
_orders = OrderedDict()


def _remember(cache, key, value, limit):
    with _lock:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > limit:
            cache.popitem(last=False)


def _slice(keys, page, size):
    page = min(max(page, 0), max(0, (len(keys)-1)//size))
    start = page*size
    return page, keys[start:start+size], start+size < len(keys)


def _digest(data):
    return hashlib.blake2s(json.dumps(data, separators=(",", ":")).encode(), digest_size=16).hexdigest()


def source_stamp(files, titles, changes=None):
    """Separate DSH job updates from changes that require a fresh ownership merge."""
    if changes is not None and isinstance(files, tuple) and len(files) == 7:
        minute, jobs, launches, related, external, paths, quota = files
        # Keep identity, attempts, permissions and native sources in the invalidation
        # key. Only a change to the timestamp of an existing DSH job is incremental.
        fixed, updates = [], {}
        for row in jobs:
            if row[1] == "dsh" and row[2] != "pending":
                fixed.append((*row[:3], *row[4:]))
                updates[row[0]] = row[3]
            else:
                fixed.append(row)
        changes.update(base=_digest([titles, minute, fixed, launches, related, external, paths]), updates=updates)
    return _digest([files, titles])


def _refresh(build, prior, changes, conversation):
    _, directory, _, versions = prior
    changed = [did for did, stamp in changes["updates"].items() if versions["updates"].get(did) != stamp]
    if not 0 < len(changed) <= 8:
        return None
    # Resolve changed rows and all their siblings with the same scoped merge as
    # the initial scan. Never re-use a snapshot after a rebind or a deletion.
    data = build(-1, "", "", conversation, "", selection=([], changed, [], 0), catalog=True)
    updates = {row_key(row): row for row in data.pop("sessions")}
    if not updates or any(k not in directory or row.get("display_owner") != directory[k].get("display_owner")
                          or row.get("dispatch_ids") != directory[k].get("dispatch_ids") for k, row in updates.items()):
        return None
    merged = directory.copy()
    for k, row in updates.items():
        merged[k] = summary(row)
    ordered = dict(sorted(merged.items(), key=lambda item: item[1]["_order"]))
    return data, ordered, list(ordered), changes


def _database_stamp():
    db = routing.database()
    result = []
    for path in (db, db.with_name(db.name + "-wal")):
        try:
            st = path.stat()
            result.append((st.st_mtime_ns, st.st_size))
        except OSError:
            result.append(None)
    return result


def read(build, detail, *, stamp, conversation, deck, query, page, limit, sid="", did="",
         deck_page=0, list_revision="", anchor="", focus_executor="", focus_owner="", force=False, changes=None):
    """Cache only summaries. Versions retain keys, never stale task contents or permissions."""
    query = query.strip().casefold()[:240]
    scope = (str(routing.database()), active_language(), conversation, query)
    start = _database_stamp()
    key = (scope, stamp)
    with _lock:
        cached = None if force else _catalogs.get(key)
    if cached is None and not query and conversation and changes and not force:
        with _lock:
            prior = next((v for (s, _), v in reversed(_catalogs.items())
                          if s == scope and v[3] and v[3]["base"] == changes["base"]), None)
        if prior:
            cached = _refresh(build, prior, changes, conversation)
            if cached:
                _remember(_catalogs, key, cached, 4)
    if cached is None:
        source = build(-1, "", "", conversation, query, catalog=True)
        directory, hits = {}, []
        for row in source.pop("sessions"):
            k = row_key(row)
            if k in directory:
                continue
            if row.pop("_match", True):
                hits.append(k)
            directory[k] = summary(row)
        cached = (source, directory, hits, changes)
        if stamp and len(directory) <= 5000:
            _remember(_catalogs, key, cached, 4)
    source, directory, hits, _ = cached
    state = deepcopy(source)
    state["server_time_ms"] = routing.now_ms()
    if deck is None:
        deck = next((k[1] for k in directory if k[1]), "")
    if conversation:
        deck = conversation
    state["deck_conversation"] = deck
    cards = [k for k, row in directory.items() if deck and k[1] == deck and row.get("display_owner", k[1]) == deck]
    shared = bool(conversation and not query)
    history = cards if shared else hits
    if conversation and query:
        owned = set(cards)
        history = [k for k in hits if k in owned]
    deck_size = limit if shared else 50
    identity = (*scope, deck, limit)
    version = _digest([identity, history, cards])
    latest = version
    current_cards, current_history = cards, history
    now = time.monotonic()
    if list_revision and (page or deck_page) and version != list_revision:
        with _lock:
            previous = _orders.get((identity, list_revision))
        # Never retain removed, transferred or no-longer-matching rows.
        if (previous and now - previous[0] < 300 and set(previous[1]).issubset(history)
                and set(previous[2]).issubset(cards)):
            _, history, cards = previous
            version = list_revision
        elif anchor:
            page = next((i//limit for i, k in enumerate(history)
                         if json.dumps(k, separators=(",", ":"), ensure_ascii=False) == anchor), page)
        state["list_updated"] = True
    if len(history) + len(cards) <= 20000:
        _remember(_orders, (identity, latest), (now, current_history, current_cards), 24)
    page, rows, more = _slice(history, page, limit)
    deck_page, shown, deck_more = _slice(cards, page if shared else deck_page, deck_size)
    state.update(supports_task_paging=True, list_revision=version, history_page=page, history_total=len(history),
                 history_keys=rows, history_more=more, history_session_ids=[k[2] for k in rows],
                 deck_page=deck_page, deck_more=deck_more, deck_total=len(cards), deck_keys=shown,
                 deck_status_counts=dict(Counter(directory[k]["status"] for k in cards)))
    keys = dict.fromkeys([*rows, *shown])
    shown_set = set(shown)
    running = [(i, k) for i, k in enumerate(current_cards)
               if k not in shown_set and directory[k]["status"] == "running"]
    if running:
        i, target = running[0]
        state["running_target"] = dict(key=target, page=i//deck_size, count=len(running))
    positions = {k:i//deck_size for i,k in enumerate(current_cards)}
    questions = {}
    if state["pending_questions"]:
        dispatched = {job:k for k, row in directory.items() for job in row.get("dispatch_ids", ())}
    for notice in state["pending_questions"]:
        k = dispatched.get(notice["dispatch_id"], row_key(notice))
        notice["session_id"] = k[2]
        questions[k] = notice["dispatch_id"]
        position = positions.get(k)
        if position is not None:
            notice["deck_page"] = position

    def matches(k):
        if conversation and k not in positions:
            return False
        if did:
            return did in directory[k].get("dispatch_ids", ()) or k[2] == did
        return sid and (sid == k[2] or sid in directory[k].get("dispatch_ids", ())) and (
            not focus_executor or (k[0], k[1]) == (focus_executor, focus_owner))

    selected = next((k for k in directory if matches(k)), None) if sid or did else None
    selected = selected or next(iter(keys), None)
    if selected:
        state["selected_key"] = selected
        keys[selected] = None
        if selected in cards:
            state["selected_page"] = cards.index(selected)//deck_size
        if selected in history:
            state["selected_history_page"] = history.index(selected)//limit
    state["sessions"] = [deepcopy(directory[k]) for k in keys]
    for row in state["sessions"]:
        row.pop("_order", None)
    missing = False
    for at, k in enumerate(keys):
        if k != selected and k not in questions:
            continue
        dispatches = directory[k].get("dispatch_ids") or []
        dispatch = did if did in dispatches else questions.get(k, dispatches[-1] if dispatches else "")
        if routing.is_identity(k[2]) and (not dispatch or routing.is_identity(dispatch)):
            hydrated = detail(k[2], dispatch, k[0], conversation)
            full = next((s for s in hydrated["sessions"] if row_key(s) == k), None)
            if full:
                state["sessions"][at] = full
            else:
                missing = True
    if not force and (missing or _database_stamp() != start):
        # A worker may have published a native ID, deleted or handed off a row
        # while the detail was loading. Discard the old projection and retry once.
        with _lock:
            _catalogs.pop(key, None)
        return read(build, detail, stamp="", conversation=conversation, deck=deck, query=query, page=page,
                    limit=limit, sid=sid, did=did, deck_page=deck_page, focus_executor=focus_executor,
                    focus_owner=focus_owner, list_revision=list_revision, anchor=anchor, force=True)
    return state
