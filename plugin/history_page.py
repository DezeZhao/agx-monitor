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
    """No actions may be issued from a projected turn. Hydrate on selection."""
    first, last = row["turns"][0], row["turns"][-1]
    fields = ("turn_id", "dispatch_id", "conversation_id", "executor", "started_ms", "started_fmt",
              "duration_s", "status", "last_event_ms", "model", "model_display", "effort",
              "workspace_kind", "receipt_policy", "session_owner", "owner_revision", "cmd_count",
              "dsh_external_running", "dsh_external_started_ms", "awaiting_user")
    turn = {k: last[k] for k in fields if k in last}
    turn.update(prompt=last.get("prompt", "")[:180], final_message=last.get("final_message", "")[:180],
                events=[], files=[])
    data = dict(row, turns=[turn], history_preview=True, turn_count=row.get("turn_count", len(row["turns"])),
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


def read(build, detail, *, stamp, conversation, deck, query, page, limit, sid="", did="",
         deck_page=0, list_revision="", anchor="", focus_executor="", focus_owner="", force=False):
    """Cache only summaries. Versions retain keys, never stale task contents or permissions."""
    query = query.strip().casefold()[:240]
    scope = (str(routing.database()), active_language(), conversation, query)
    key = (scope, stamp)
    with _lock:
        cached = None if force else _catalogs.get(key)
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
        cached = (source, directory, hits)
        if stamp and len(directory) <= 5000:
            _remember(_catalogs, key, cached, 4)
    source, directory, hits = cached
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
    for notice in state["pending_questions"]:
        position = positions.get(row_key(notice))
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
    if selected:
        at = list(keys).index(selected)
        focus = state["sessions"][at]
        dispatch = did if did in focus.get("dispatch_ids", ()) else next(iter(focus.get("dispatch_ids", [])[-1:]), "")
        if routing.is_identity(selected[2]) and (not dispatch or routing.is_identity(dispatch)):
            hydrated = detail(selected[2], dispatch, selected[0], conversation)
            full = next((s for s in hydrated["sessions"] if row_key(s) == selected), None)
            if full:
                state["sessions"][at] = full
            elif not force:
                return read(build, detail, stamp="", conversation=conversation, deck=deck, query=query, page=page,
                            limit=limit, sid=sid, did=did, deck_page=deck_page, focus_executor=focus_executor,
                            focus_owner=focus_owner, force=True)
    return state
