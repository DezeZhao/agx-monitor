"""Exercise the loading dialog through the real panel's host messages."""
import unittest

from test_audit_panel import exercise_panel
from test_language import PAGE, ROOT
from test_multitask_ui import chromium

SETUP = PAGE.split("async function start(){", 1)[0].replace(
    "if(name==='check_monitor_update')return", "if(name==='check_monitor_update')checks++;if(name==='check_monitor_update')return")
DIALOG = r'''
let checks=0, copied='';
async function start(){
  state.runtime={installed_version:'2.8.15',tool_loading:{status:'config_only',mode:'recommended',
    eager:['open_codex_monitor','continue_monitor_dispatch'],lazy:['respond_to_dsh_delegation','get_dispatch_status'],
    disabled:['list_dsh_models'],migrated:true,undo_available:true}};
  frame.src='panel.html';
  await until(()=>q('textarea[data-editor]'),'task');
  Object.defineProperty(frame.contentWindow.navigator,'clipboard',{value:{writeText:async s=>{copied=s;}}});
  for (let lang of ['zh-CN','en']){
    if(lang==='en')await change(lang);
    for(let width of [320,345,346,360,390,391,480,481,780,781,1050,1051,1080]){
      frame.style.width=width+'px'; await wait(40);
      const label=lang+width, old=checks;
      const key=(el,key)=>el.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key,bubbles:true}));
      const more=q('#more-btn'), item=q('#menu-tools');
      check(more.getBoundingClientRect().width,'hidden menu '+label);
      more.focus();key(more,'ArrowDown');
      check(item.getBoundingClientRect().width,'hidden entry '+label);
      for(let i=0;i<20&&doc().activeElement!==item;i++)key(doc().activeElement,'ArrowDown');
      check(doc().activeElement===item,'keyboard '+label);
      item.click();
      const dialog=q('#tools-dialog');
      check(dialog.open&&q('#more-menu').hidden,'open '+label);
      check(q('#tools-title').textContent===(lang==='en'?'Tool loading and recovery':'工具加载与恢复'),'title '+label);
      check(q('#tools-count').textContent.includes('2')&&q('#tools-hint').textContent.includes('--undo'),'preferences '+label);
      q('#tools-details summary').click();
      check(q('#tools-list').innerText.includes('respond_to_dsh_delegation'),'names '+label);
      check(dialog.scrollWidth<=dialog.clientWidth+1&&dialog.getBoundingClientRect().right<=width,'overflow '+label);
      copied='';q('#tools-copy').click();await wait(1);
      check(copied.includes('doctor --host')&&copied.includes('--mode lazy')&&!copied.includes('--apply'),'copy '+label);
      q('#tools-close').click();check(!dialog.open&&old===checks,'close or extra network check '+label);
    }
  }
  state.runtime={installed_version:'2.8.15',tool_loading:{status:'invalid'}};
  push();await wait(100);
  q('#more-btn').click();q('#menu-tools').click();
  await until(()=>q('#tools-details').hidden,'stale configuration');
  frame.contentWindow.navigator.clipboard.writeText=async()=>{throw Error('denied')};
  q('#tools-copy').click();
  await until(()=>frame.contentWindow.getSelection().toString().includes('--mode recommended'),'manual copy');
  check(writes.join()==='set_monitor_language','unexpected action '+writes.join());
  document.body.dataset.result='passed';
}
start().catch(e=>{document.body.dataset.result=e.message;});
</script>'''


@unittest.skipUnless(chromium(), "requires Chromium")
class ToolLoadingDialog(unittest.TestCase):
    def test_local_summary_copy_language_and_keyboard(self):
        self.assertEqual(exercise_panel(ROOT/"plugin/ui/app.html", SETUP+DIALOG), "passed")
