"""Page membership must be independent of focus, payload trimming and chat cards."""
import json
import unittest
from unittest.mock import patch
import test_issue121_panel as panel


class TaskPages(unittest.TestCase):
    setUp = panel.FocusedPanel.setUp
    seed = panel.FocusedPanel.seed

    def read(self, page=0, **overrides):
        args = dict(conversation_id="ag", history_page=page, include_conversation_tasks=True, preview_history=True)
        data = self.server.get_codex_state(**(args | overrides)).structuredContent
        self.assertNotIn("error", data)
        return data

    def test_boundaries(self):
        self.seed(123)
        for n in (123, 101, 100, 99, 51, 50, 49, 16, 15, 14, 2, 1, 0):
            with self.routing.connection(True) as db:
                db.execute("UPDATE jobs SET conversation='ag'")
                db.execute("DELETE FROM jobs WHERE started>?", (n,))
            global_view = 14 <= n <= 16
            size = 15 if global_view else 50
            keys = []
            for page in range(max(1, (n + size - 1)//size)):
                state = self.read(page, all_history=global_view)
                self.assertEqual((state["deck_total"], state["history_total"]), (n, n))
                self.assertEqual(state["history_more"], (page+1)*size < n)
                self.assertEqual(sum(state["deck_status_counts"].values()), n)
                if not global_view:
                    self.assertEqual(state["deck_keys"], state["history_keys"])
                keys.extend(state["history_session_ids"])
            self.assertEqual(keys, [f"thread-{i}" for i in reversed(range(n))])
            self.assertEqual(self.read(999999, all_history=global_view)["history_page"], max(0, (n-1)//size))

    def test_deep_page_and_live_revision(self):
        self.seed(123)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET conversation='ag'")
        args = dict(session_id="thread-122")
        state = self.read(1, **args)
        self.assertEqual(len(state["sessions"]), 51)
        self.assertEqual(state["selected_page"], 0)
        with patch.object(self.routing, "job_trace", wraps=self.routing.job_trace) as traces:
            third = self.read(2, **args)
            self.assertEqual([c.args[1]["id"] for c in traces.call_args_list], ["job-122"])
            self.assertEqual(len(third["deck_keys"]), 23)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET status='running',started=300,updated=301 WHERE id='job-0'")
        held = self.read(1, list_revision=state["list_revision"], **args)
        self.assertTrue(held["list_updated"])
        self.assertEqual(held["history_keys"], state["history_keys"])
        self.assertEqual(held["running_target"]["key"][-1], "thread-0")
        self.assertEqual(self.read()["history_session_ids"][0], "thread-0")
        with self.routing.connection(True) as db:
            db.execute("DELETE FROM jobs WHERE id='job-122'")
        after = self.read(1, list_revision=state["list_revision"], **args)
        self.assertNotIn("thread-122", [s["session_id"] for s in after["sessions"]])
        self.assertEqual(after["deck_total"], 122)

    def test_search_and_deck(self):
        self.seed(70)
        state = self.read(0, all_history=True, browse_owner="other", query="response 12", deck_page=1)
        self.assertEqual(state["history_total"], 1)
        self.assertEqual(state["deck_total"], 68)
        self.assertEqual(len(state["deck_keys"]), 18)
        self.assertEqual(state["history_session_ids"], ["thread-12"])

    def test_receipts_and_run_order(self):
        import dsh_alerts
        self.seed(4)
        with self.routing.connection(True) as db:
            dsh_alerts.install(db)
            db.execute("UPDATE jobs SET conversation='ag'")
            db.execute("UPDATE jobs SET native_session_id='thread-0' WHERE id IN ('job-1','job-3')")
            db.execute("UPDATE jobs SET status='running' WHERE id IN ('job-2','job-3')")
            db.execute("UPDATE jobs SET updated=9999 WHERE id='job-2'")
            db.executemany("INSERT INTO monitor_receipt_policy VALUES (?,?,'off','private',NULL)",
                           [('job-0','silent'),('job-1','normal'),('job-3','unknown')])
        result = self.read(session_id="thread-0")
        self.assertEqual(result["history_session_ids"], ["thread-0","thread-2"])
        self.assertEqual([t.get("receipt_policy") for t in result["sessions"][0]["turns"]], ["silent","normal",None])
        self.assertNotIn("private", json.dumps(result))
        self.assertEqual(self.read(query="response 1")["history_total"], 1)

    def test_history_resolves_external_root_only_for_possible_external_chats(self):
        import dispatch_workspace as ws
        root = self.host.path / "scratch"
        outside = self.host.path / "external"
        with patch.object(ws, "external_root", return_value=outside) as resolve:
            self.assertFalse(ws.scratch_session(root / "project", root))
            self.assertTrue(ws.scratch_session(root / "codex-tasks" / "task-1", root))
            self.assertTrue(ws.scratch_session(root / "conversations" / "chat-1", root))
            resolve.assert_not_called()
            self.assertTrue(ws.scratch_session(outside / "conversations" / "chat-1", root))
            resolve.assert_called_once_with()
            self.assertFalse(ws.scratch_session(outside / "other" / "chat-1", root))

    def test_mixed_rows_handoff_and_unbound_launches(self):
        self.seed(6)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET native_session_id='shared', trace=json_set(trace,'$.session_id','shared')")
            db.execute("UPDATE jobs SET executor='codex' WHERE id IN ('job-2','job-3')")
            db.execute("UPDATE jobs SET started=NULL, status='pending' WHERE id='job-5'")
        state = self.read(all_history=True, session_id="shared", focus_owner="other", focus_executor="codex")
        self.assertEqual(state["history_total"], 3)
        self.assertEqual(state["deck_total"], 0)
        self.assertEqual(len(set(map(tuple,state["history_keys"]))), 3)
        focus, = [r for r in state["sessions"] if not r.get("history_preview")]
        self.assertEqual(focus["dispatch_ids"], ["job-2","job-3"])
        self.assertEqual(self.read()["history_total"], 0)
        self.assertNotIn("response 4", json.dumps(self.read(session_id="shared")))

    def test_large_page_never_drops_a_key(self):
        self.seed(51)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET conversation='ag', prompt=?", ("跨页🙂"*5000,))
            db.execute("UPDATE jobs SET trace=json_set(trace,'$.final_message',?)", ("长答复"*100000,))
        data = self.read(session_id="thread-0")
        self.assertLessEqual(self.server._payload_size(data),750000)
        self.assertEqual(len(data["sessions"]),51)
        self.assertEqual(data["history_session_ids"],[s["session_id"] for s in data["sessions"][:50]])
        self.assertIn("prompt_revision", data["sessions"][-1]["turns"][0])

    def test_poll_and_incremental_update(self):
        self.seed(22)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET conversation='ag'")
        data = self.read()
        with patch.object(self.dashboard, "_build_state", wraps=self.dashboard._build_state) as build:
            self.assertFalse(self.read(last_fingerprint=data["fingerprint"])["changed"])
            self.assertEqual(build.call_count,0)
            with self.routing.connection(True) as db:
                db.execute("UPDATE jobs SET updated=999 WHERE id='job-2'")
            updated = self.read()
            self.assertEqual(updated["history_session_ids"][0], "thread-2")
            self.assertTrue(all(call.kwargs.get("selection") for call in build.call_args_list))

    def test_native_schedule_start_and_missing_time(self):
        from history_page import order
        def row(sid, start, external=None):
            return dict(session_id=sid, status="running", updated_ms=900, turns=[
                dict(status="running", started_ms=start, dsh_external_running=bool(external),
                     dsh_external_started_ms=external)])
        rows = [row("a",None),row("b",100),row("d",1,101),row("c",100)]
        self.assertEqual([s["session_id"] for s in sorted(rows,key=order)],["d","b","c","a"])

    def test_web_and_mcp_share_order_and_scope(self):
        import threading
        from http.client import HTTPConnection
        self.seed(53)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET conversation='ag' WHERE id!='job-5'")
        class Quiet(self.dashboard.DashboardHandler):
            def log_message(self, *_):
                pass
        with self.dashboard.ThreadingHTTPServer(("127.0.0.1",0), Quiet) as http:
            thread = threading.Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                for page in (0, 1, 999999):
                    mcp = self.read(page, session_id="thread-52")
                    conn = HTTPConnection(*http.server_address, timeout=10)
                    try:
                        conn.request("GET", "/api/state?scope=current&conversation_id=ag&preview=1"
                                     f"&session_id=thread-52&limit=50&page={page}")
                        web = json.load(conn.getresponse())
                    finally:
                        conn.close()
                    for key in ("history_total","deck_total","history_page","deck_page","deck_keys",
                                "history_keys","list_revision","selected_page","deck_status_counts"):
                        self.assertEqual(web[key], json.loads(json.dumps(mcp[key])))
                    self.assertNotIn("thread-5", web["history_session_ids"])
            finally:
                http.shutdown()
                thread.join()
