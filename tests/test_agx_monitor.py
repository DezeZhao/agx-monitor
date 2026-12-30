"""Contracts for the shipped agx panel, including restored pre-fork tool results."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

from test_audit_panel import PAGE, chromium, exercise_panel
import test_issue121_panel as panel

ROOT = Path(__file__).resolve().parents[1]


class Integration(unittest.TestCase):
    def test_bundled_sources_and_identity(self):
        sources = ROOT / "ui-patch/patches"
        for name in ("run_models.py", "history_page.py"):
            self.assertEqual((ROOT / "plugin" / name).read_bytes(), (sources / name).read_bytes())
        self.assertEqual((ROOT / "plugin/assets/logo.svg").read_bytes(), (sources / "logo-color-1a.svg").read_bytes())
        self.assertEqual((sources / "logo.svg").read_bytes(), (sources / "logo-color-1a.svg").read_bytes())
        for path in ("plugin/plugin.json", ".codex-plugin/plugin.json"):
            data = json.loads((ROOT / path).read_bytes())
            self.assertEqual(data["name"], "agx-monitor")
            self.assertEqual(data.get("interface", data)["displayName"], "agx-monitor")
            self.assertEqual(data["repository"], "https://github.com/DezeZhao/agx-monitor")
            self.assertNotRegex(json.dumps(data), "(?i)deepseek|dsh")
        for name in ("README.md", "README.en.md", "INSTALL_SKILL.md", "INSTALL_SKILL.en.md"):
            self.assertNotRegex((ROOT / name).read_text(encoding="utf-8"), "(?i)deepseek|dsh")
        html = (ROOT / "plugin/ui/app.html").read_text(encoding="utf-8")
        for marker in ("PATCH", "EXT"):
            for edge in ("START", "END"):
                self.assertEqual(html.count(f"AGY_MONITOR_UI_{marker}_{edge}"), 1)
        for name in ("monitor-ui-agy.css", "monitor-ui-ext.js"):
            self.assertEqual(html.count((sources / name).read_text(encoding="utf-8").strip()), 1)

    @unittest.skipUnless(chromium(), "requires Chromium")
    def test_codex_panel(self):
        host = PAGE.split("async function run(){", 1)[0].replace("  const name=data.params?.name;", """
  const name=data.params?.name;
  if(name==='control_session_access')return reply(data.id,{host:{scope:'off'},worker:{scope:'off'}});
""")
        self.assertEqual(exercise_panel(ROOT/"plugin/ui/app.html", host + AGX, bundled=True), "passed")


class History(unittest.TestCase):
    setUp = panel.FocusedPanel.setUp
    seed = panel.FocusedPanel.seed

    def test_codex_projection_precedes_paging_and_preserves_catalog(self):
        import history_page as history
        self.seed(24)
        with self.routing.connection(True) as db:
            db.execute("UPDATE jobs SET conversation='ag'")
            db.execute("UPDATE jobs SET executor='codex' WHERE started <= 12")
        def read(**kw):
            return self.server.get_codex_state(conversation_id="ag", history_page=0,
                include_conversation_tasks=True, **kw).structuredContent
        with patch.object(self.routing.session_routes, "_project_chats", return_value={"ag": ("[]", "ABC")}):
            before = read()
            filtered = read(codex_only=True, last_fingerprint=before["fingerprint"])
            self.assertEqual(filtered["history_project_counts"], {"abc": 12})
            self.assertEqual(filtered["history_project_running"], [])
            self.assertEqual(len(filtered["deck_keys"]), 10)
            self.assertEqual(list(filtered["deck_positions"].values()), [0]*10 + [1]*2)
            self.assertTrue(all(row["executor"] == "codex" for row in filtered["sessions"]))
            self.assertEqual(len(read(limit=4, codex_only=True)["history_keys"]), 4)
            self.assertEqual(read()["history_total"], 24)
        row = before["sessions"][0]
        row["turns"][-1].update(codex_context={"used": 1}, dsh_context={"used": 2})
        for field in ("codex_context", "dsh_context"):
            self.assertIn(field, history.summary(row)["turns"][0])
            self.assertNotIn(field, history.summary(row, minimal=True)["turns"][0])

    def test_direct_and_wrapped_aliases(self):
        import dsh_approvals as approvals
        for name in ("agx-monitor", "agx-monitor_monitor", "antigravity-codex-monitor_monitor"):
            call = dict(name="call_mcp_tool", args=dict(ServerName=name, ToolName=approvals.TOOL, Arguments={"a":1}))
            self.assertEqual(approvals.tool_arguments(call), {"a":1})
        for prefix in ("mcp_agx-monitor_monitor_", "mcp_agx_monitor_", "mcp_antigravity-codex-monitor_monitor_"):
            self.assertEqual(approvals.tool_arguments(dict(name=prefix + approvals.TOOL, args={"a":1})), {"a":1})

    def test_truncated_transcript_parent_window_and_exact_precedence(self):
        import run_models as models
        def lazy(tool, args, server="agx-monitor_monitor"):
            return dict(name="call_mcp_tool", args=dict(ServerName=json.dumps(server),
                        ToolName=json.dumps(tool), Arguments=args))
        for tool, kind in (("steer_monitor_dispatch","steer"), ("reply_to_monitor_question","reply")):
            for server in ("agx-monitor_monitor", "antigravity-codex-monitor_monitor"):
                args = {"dispatch_id":"p",kind+"_id":"k"}
                child = uuid.uuid5(uuid.NAMESPACE_URL, f"antigravity-monitor/{kind}/k")
                self.assertEqual(models._dispatch_ids(lazy(tool, args, server)), (f"{kind}-{child.hex}",))
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path, "home", return_value=Path(tmp)):
            full, compact = models.transcript_paths("ag")[:2]
            full.parent.mkdir(parents=True)
            call = lazy("continue_monitor_dispatch", '{"parent_dispatch_id":"p","reply":"long\n<truncated 42 bytes>')
            rec = dict(model="alpha-high",created_at="1970-01-01T00:00:01Z",tool_calls=[call])
            full.write_text(json.dumps(rec),encoding="utf-8")
            job = dict(conversation="ag", id="child", parent_dispatch_id="p", created=16000)
            self.assertEqual(models.dispatcher(job), ("alpha","high"))
            self.assertEqual(models.dispatcher(dict(job, created=16001)), ("",""))
            self.assertEqual(models.dispatcher(dict(job, parent_dispatch_id="other")), ("",""))
            exact = lazy("open_codex_monitor_batch", {"tasks":[{"prompt":"task", "dispatch_id":"child"}]})
            compact.write_text(json.dumps(dict(rec,model="beta-low",tool_calls=[exact])),encoding="utf-8")
            self.assertEqual(models.dispatcher(job), ("beta","low"))


AGX = r"""
function clean(label) {
  const text = [doc().body.innerText];
  for (const el of doc().querySelectorAll('[title],[aria-label],[aria-description],[placeholder],input,button,select')) {
    if (!el.getClientRects().length || !el.checkVisibility()) continue;
    for (const key of ['aria-label','aria-description','title','placeholder']) text.push(el.getAttribute(key));
  }
  check(!/deepseek|dsh/i.test(text.join(' ')), 'provider leaked in '+label);
}
async function run(){
  const other=job('DeepSeek',baseline+100);
  other.executor=other.turns[0].executor='dsh';
  const defaults={default_executor:'dsh',dispatch_policy:'on-demand',workspace_mode:'auto',dsh_receipt:'normal',
    codex:{policy:'allow_override',speed:'inherit'},dsh:{policy:'allow_override',model:'DeepSeek'}};
  Object.assign(state,{global_defaults:defaults, dsh_model_policy:'allow_override',runtime:{installed_version:'2.8.15',
    tool_loading:{status:'config_only',eager:['open_codex_monitor'],lazy:['list_dsh_models','read_session'],
      disabled:['respond_to_dsh_delegation']}}});
  window.catalog={models:[{model:'one',configured:true,efforts:['medium']},{model:'DeepSeek'}]};
  const hit=async sel=>{
    const el=q(sel);
    check(el && el.offsetWidth && !el.disabled && !el.closest('[inert]'), 'unavailable '+sel);
    el.click();await wait(60);clean(sel);
  };
  for(const lang of ['zh-CN','en'])for(const width of [360,519,520,780,781,819,820,1280]){
    Object.assign(state,{sessions:[other,first,job('second',baseline-500)],language:lang,route_executor:'dsh'});
    frame.style.width=width+'px';frame.style.height='820px';
    await new Promise(done=>{frame.onload=done;frame.src='panel.html?width='+width+'&lang='+lang});
    await until(()=>q('.round-pair')&&doc().documentElement.lang===lang,'ready '+lang+width);
    await wait(100);
    const root=doc().documentElement;
    clean('history');
    check(root.dataset.agyMode===(width<520?'glance':'full'),'view '+width);
    if(width<520){
      await until(()=>q('#agy-glance').innerText.includes('first'),'glance task '+width+' '+q('#agy-glance').innerText);
      await hit('#agy-glance-toggle');
      check(root.dataset.agyMode==='full','return');
    }
    await hit('#more-btn');
    check(q('#menu-theme').innerText===(lang==='en'?'Appearance':'外观'),'appearance entry');
    await hit('#menu-theme');await hit('#agy-appearance-theme');
    await hit('#agy-appearance-theme-options [data-value=dark]');
    check(root.dataset.theme==='dark','dark theme');
    await hit('#agy-appearance-close');
    await hit('#more-btn');await hit('#menu-tools');await hit('#tools-lazy');
    check(q('#tools-list').innerText.includes('read_session')&&q('#tools-lazy b').innerText==='1','tool count');
    await hit('#tools-disabled');await hit('#tools-close');
    await hit('#more-btn');await hit('[data-target=defaults-btn]');await hit('#defaults-tab-codex');
    q('#defaults-tab-codex').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    check(q('#defaults-tab-general').getAttribute('aria-selected')==='true','keyboard wrap');
    await hit('#defaults-tab-codex');await hit('[data-open-global-model=codex]');
    await until(()=>q('#model-settings').open,'models');
    clean('model settings');q('#model-settings').close();q('#defaults-dialog').close();
    await hit('#more-btn');await hit('#access-entry');
    await until(()=>q('#access-target-segments'),'access');
    await hit('#access-target-segments [data-value=worker]');q('#session-access').close();
    if(width>=820){
      const header=()=>q('.chat-header').getBoundingClientRect().height;
      const height=header();
      for(const sid of ['second','first']){
        await hit('.side-item[data-sid="'+sid+'"]');
        check(height===header(),'header moved '+width);
      }
    }
    state.sessions=[];push();await wait(100);clean('empty');
  }
}
run().then(()=>document.body.dataset.result='passed',e=>document.body.dataset.result=String(e.stack));
</script>"""
