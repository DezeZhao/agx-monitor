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

