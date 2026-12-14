import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {mkdir,copyFile,writeFile,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
// Opt-in Windows smoke test. Requires a local Obsidian executable and built plugin.
const {HANDNOTE_OBSIDIAN:exe,HANDNOTE_TEST_PLUGIN:pluginDir}=process.env;
assert(process.platform==='win32' && exe && pluginDir);
const home=resolve('build');
await mkdir(home,{recursive:true});
const root=await mkdtemp(join(home,'ui-')),profile=join(root,'profile'),vault=join(root,'演示 & Vault');
const plugin=join(vault,'.obsidian/plugins/handnote');
const json=(file,data)=>writeFile(file,JSON.stringify(data));
await mkdir(plugin,{recursive:true});await mkdir(profile);
await json(join(profile,'obsidian.json'),{vaults:{ee12345678123456:{path:vault,ts:Date.now(),open:true,trust:true}}});
await json(join(vault,'.obsidian/community-plugins.json'),['handnote']);
await json(join(plugin,'data.json'),{language:'zh'});
for(const file of ['manifest.json','main.js','styles.css'])await copyFile(join(pluginDir,file),join(plugin,file));
let instance,app,one,two,ctx,w;
async function boot(){
 await rm(join(profile,'DevToolsActivePort'),{force:true});
 instance=spawn(exe,['--user-data-dir='+profile,'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--disable-gpu','--window-position=-5000,-5000','--disable-background-networking','--disable-extensions'],{windowsHide:true,env:{...process.env,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,HANDNOTE_BACKUP_DIR:root},stdio:'ignore'});

 let endpoint;
 for(let i=0;i<100;i++){
   await delay(120);
   const data=await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>null);
   if(data){endpoint='http://127.0.0.1:'+data.split('\n')[0].trim();break;}
 }
 assert(endpoint);
 app=await chromium.connectOverCDP(endpoint,{timeout:7000});
 ctx=app.contexts()[0];
 w=ctx.pages()[0]||await ctx.waitForEvent('page',{timeout:8000});
 w.setDefaultTimeout(9000);
 w.on('pageerror',e=>console.log('pageerror',e.message));
 await w.waitForFunction(()=>window.app?.workspace?.layoutReady);
 const current=await w.evaluate(()=>app.vault.adapter.getBasePath());
 assert.equal(current,vault);
 const trust=w.getByText(/^(信任仓库作者并启用插件|Trust author and enable plugins)$/i);
 if(await trust.count()) await trust.click();
 await w.waitForFunction(()=>!!app.plugins.plugins.handnote);

}
async function shutdown(){
 if(app) {await app.newBrowserCDPSession().then(c=>c.send('Browser.close')).catch(()=>{});await app.close().catch(()=>{});app=null;}
 for(let i=0;i<20 && instance?.exitCode===null;i++)await delay(100);
 if(instance?.exitCode===null){instance.kill();await delay(600);}
}
import {fixtures} from './live-fixtures.mjs';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
import {rename} from 'node:fs/promises';
try {
 if (process.env.HANDNOTE_DOCUMENT_TEST) {
   const zip=join(root,'zip.mjs');
   await build({entryPoints:['../../src/storage/zip-store.ts'],bundle:true,format:'esm',outfile:zip});
   const {storedZip}=await import(pathToFileURL(zip).href);
   const {archive,source}=await fixtures(vault,storedZip);
   const md='lesson (HandNote).handnote';
   await rename(join(vault,'lesson.handnote'),join(vault,md));
   await boot();
   await run(true,{md,archive,source});
 } else {
   await boot();
   await run(false);
 }
 async function run(documents,data) {
 assert.equal(await w.evaluate(()=>app.plugins.plugins.handnote.appendMode),'ask');
 assert.equal(await w.evaluate(()=>app.plugins.plugins.handnote.liveAccess.enabled),false);
 await w.evaluate(()=>{app.setting.open()});
 await delay(250);
 await w.evaluate(()=>{app.setting.openTabById('handnote')});
 await delay(480);
 const settingsPage=ctx.pages().find(x=>x.url()==='about:blank')??w;
 const setup=settingsPage.locator('details.hn-ai-setup');
 if(!await setup.evaluate(el=>el.open))await setup.locator('summary').first().click();
 await setup.locator('.hn-ai-live input').check();
 assert.equal(await w.evaluate(()=>app.plugins.plugins.handnote.liveAccess.enabled),true);
 await w.evaluate(()=>{app.setting.close()});
 await delay(250);
 const setMode=async mode=>{
   await w.evaluate(()=>{app.setting.open()});
   await delay(250);
   await w.evaluate(()=>{app.setting.openTabById('handnote')});
   await delay(480);
   const settings=ctx.pages().find(x=>x.url()==='about:blank')??w;
   settings.setDefaultTimeout(7000);
   const box=settings.locator('details.hn-ai-setup');
   if(!await box.evaluate(el=>el.open))await box.locator('summary').first().click();
   if(mode==='revoke') await box.getByText('撤销所有手记的会话授权',{exact:true}).click();
   else await box.locator('.hn-ai-approval input[value="'+mode+'"]').check();
   assert.equal(await w.evaluate(()=>app.plugins.plugins.handnote.appendMode),mode==='revoke'?'session':mode);
   assert.equal(await box.getByText('撤销所有手记的会话授权',{exact:true}).isVisible(),mode==='revoke'||mode==='session');
   await w.evaluate(()=>{app.setting.close()});
   await delay(250);
 };
 const connect=async(flags=['--write','--edit'])=>{
 const c=new Client({name:'test',version:'1'});
 const transport=new StdioClientTransport({command:process.execPath,args:[resolve('dist/server.js'),'--vault',vault,...flags],env:{...process.env,LOCALAPPDATA:root,HANDNOTE_BACKUP_DIR:root}});
 await c.connect(transport); c.serverPid=transport.pid; return c;};
 one=await connect();two=await connect();
 const call=async(name,args,c=one,fail=false)=>{
   const r=await c.callTool({name,arguments:args});
   if(r.isError){console.log(name,'rejected',r.content[0].text.slice(0,260));if(!fail)throw Error('unexpected error');return null}
   assert(!fail);return JSON.parse(r.content[0].text)
 };
 if(documents){
   const {md,archive,source}=data;
   await setMode('auto');
   const note='exam.handnote';
   await w.evaluate(async n=>{const l=app.workspace.getLeaf(true);await l.openFile(app.vault.getAbstractFileByPath(n));window.v=l.view},note);
   await w.waitForFunction(()=>v?.editor?.doc&&!v.reviewingRecovery);
   await delay(800);
   const get=note=>call('get_objects',{note,page:1,strokes:true});
   const ref=(note,m)=>({note,page:1,revision:m.revision,pageRevision:m.pageRevision});
   const approve=async args=>{
     const p=call('edit_note',args);p.catch(()=>{});
     await Promise.race([w.locator('.hn-append-review .mod-cta').click(),p]);
     assert.equal((await p).confirmation,'user');
   };
   const a=await call('render_page',{note,page:1});
   assert.equal(a.pdf.revision,source.sha256);
   const b=await call('edit_note',{...ref(note,a),add:[{id:'proof',type:'formula',latex:'c=10',x:150,y:225}]});
   assert.equal(b.via,'editor');
   await approve({...ref(note,b),update:[{id:'proof',latex:'c=\\sqrt{6^2+8^2}=10'}]});
   const c=await get(note);
   assert.equal(c.objects.filter(o=>o.type==='stroke').length,4);
   assert.match(c.objects.find(o=>o.id==='proof').latex,/sqrt/);
   assert.deepEqual((await readFile(join(vault,note))).subarray(0,archive.length),archive);
   assert.equal((await call('render_page',{note,page:1})).pdf.revision,source.sha256);
   console.log('PDF editor append/update, ink and archive prefix verified');
   const body=await readFile(join(vault,'lesson.md'));
   await w.evaluate(async()=>{const m=app.plugins.plugins.handnote.mdInk; const l=app.workspace.getLeaf(true);await m.openAnnotations('lesson.md',l);window.layer=m.layerOf(l.view);});
   // This fixture deliberately has an old anchor. Wait for native relocation/autosave.
   await w.waitForFunction(()=>window.layer?.readyForAddition && !layer.store.dirty && !layer.store.reviewing &&
     layer.store.doc.pages[0].strokes[0].anchor.line===3);
   const patch=async id=>{const x=await get(md);return {...ref(md,x),markdownRevision:x.markdown.markdownRevision,add:[{type:'annotation',anchorId:'ink0',id,text:'10 m'}]}};
   await approve(await patch('answer'));
   assert.deepEqual(await readFile(join(vault,'lesson.md')),body);
   assert((await get(md)).objects.some(o=>o.id==='answer'));
   assert(await w.evaluate(()=>layer.store.doc.pages[0].items.some(i=>i.id==='answer')));
   // Faults are confined to this disposable Obsidian renderer. Drop the
   // signed *final* reply only, never replace the real vault write with a stub.
   const inject=async mode=>w.evaluate(mode=>{
     const fs=require('fs').promises, rename=fs.rename, process=app.vault.process;
     window.faultStage='armed';
     if(mode==='fail'||mode==='pause'){
       app.vault.process=async function(file,fn,...args){
         if(file.path!==layer.store.path) return process.call(this,file,fn,...args);
         app.vault.process=process;
         if(mode==='fail') throw Error('simulated storage failure');
         const saved=await process.call(this,file,fn,...args);
         window.faultStage='saved';
         await new Promise(resolve=>window.resumeSave=resolve);
         return saved;
       };
       return;
     }
     fs.rename=async function(from,to){
       if(typeof to==='string' && to.endsWith('/reply') && from.endsWith('/answering') &&
         JSON.parse((await fs.readFile(from,'utf8')).slice(64)).outcome==='saved'){
         fs.rename=rename;
         window.faultStage='saved';
         if(mode==='corrupt'){
           await fs.writeFile(to.replace(/reply$/,'prepared'),'invalid');
           await fs.writeFile(from,'invalid');
           return rename.call(this,from,to);
         }
         if(mode==='late') await new Promise(resolve=>window.resumeSave=resolve);
         else throw Error('simulated lost receipt');
       }
       return rename.call(this,from,to);
     };
   },mode);
   const send=async (args,c=one,options)=>{
     const p=c.callTool({name:'edit_note',arguments:args},undefined,options);
     p.catch(()=>{});
     await Promise.race([w.locator('.hn-append-review .mod-cta').click(),p]);
     return p;
   };
   const result=r=>JSON.parse(r.content[0].text);
   const exists=async id=>(await get(md)).objects.filter(o=>o.id===id).length;
   const failed=await patch('notWritten'),before=await readFile(join(vault,md));
   await inject('fail');
   assert.equal(result(await send(failed)).code,'NOT_APPLIED');
   assert.deepEqual(await readFile(join(vault,md)),before);
   for(const mode of ['drop','late']){
     const args=await patch(mode);
     await inject(mode);
     const receipt=result(await send(args));
     assert.equal(receipt.via,'editor');
     assert.match(receipt.verifiedDigest,/^[a-f0-9]{64}$/);
     assert.equal(receipt.verifiedDigest,(await get(md)).revision);
     assert.equal(await exists(mode),1);
     if(mode==='late'){await w.evaluate(()=>window.resumeSave());await delay(300);}
     assert.equal(result(await one.callTool({name:'edit_note',arguments:args})).code,'ALREADY_APPLIED');
   }
   console.log('Markdown pre-save failure, dropped and late receipts, duplicate and same-text distinct IDs OK');
   const uncertain=await patch('badReceipt');
   await inject('corrupt');
   const failedProof=result(await send(uncertain));
   assert.equal(failedProof.code,'OUTCOME_UNKNOWN');
   assert.equal(failedProof.retryable,false);
   assert.equal(failedProof.action,'inspect_ids');
   assert.match(failedProof.message,/badReceipt/);
   assert.equal(await exists('badReceipt'),1);
   console.log('Corrupt proof + reply remain unknown even with matching object text and ID');
   const beforeExit=await patch('exitBefore');
   const ended=assert.rejects(two.callTool({name:'edit_note',arguments:beforeExit}));
   await w.locator('.hn-append-review').waitFor();
   process.kill(two.serverPid);await ended;
   await w.locator('.hn-append-review').waitFor({state:'hidden'});
   assert.equal(await exists('exitBefore'),0);
   await two.close();two=await connect();
   let lastArgs;
   for(const mode of ['cancel','exitAfter']){
     lastArgs=await patch(mode);
     await inject('pause');
     const ctrl=new AbortController();
     const done=assert.rejects(send(lastArgs,two,{signal:ctrl.signal}));
     await w.waitForFunction(()=>window.faultStage==='saved');
     if(mode==='cancel')ctrl.abort();else process.kill(two.serverPid);
     await w.evaluate(()=>window.resumeSave());await done;await delay(600);
     assert.equal(await exists(mode),1);
   }
   await two.close();two=await connect();
   await shutdown();await boot();
   assert.equal(await exists('exitAfter'),1);
   const stale=result(await two.callTool({name:'edit_note',arguments:lastArgs}));
   assert.equal(stale.code,'REVISION_CHANGED');
   assert.equal(await exists('exitAfter'),1);
   console.log('Markdown writer exit before and after save, cancellation during save, restart and stale resubmit OK');
   await w.evaluate(async()=>{
     const m=app.plugins.plugins.handnote.mdInk;
     const l=app.workspace.getLeavesOfType('markdown').find(l=>l.view.file?.path==='lesson.md')??app.workspace.getLeaf(true);
     if(!m.layerOf(l.view))await m.openAnnotations('lesson.md',l);
     window.layer=m.layerOf(l.view);
   });
   await w.waitForFunction(()=>window.layer?.readyForAddition && !layer.store.dirty && !layer.store.reviewing);
   const p=call('edit_note',await patch('stale'),one,true);p.catch(()=>{});
   await w.locator('.hn-append-review').waitFor();
   await w.evaluate(()=>layer.view.dispatch({changes:{from:0,insert:'moved\\n'}}));
   await w.locator('.hn-append-review .mod-cta').click();
   await p;
   assert(!(await get(md)).objects.some(o=>o.id==='stale'));
   console.log('Markdown live append, unchanged body, stale anchor rejected');
   return;
 }
 const note='lesson.handnote';
 const ref=m=>({note,page:1,revision:m.revision,pageRevision:m.pageRevision});
 let initial=await call('create_note',{note,add:[{type:'formula',id:'problem',x:55,y:80,latex:'2x+3=11,\\quad x=5',size:24,color:'#0000FF'}]});
 await w.waitForFunction(n=>app.vault.getAbstractFileByPath(n)!=null,note);
 await w.evaluate(async n=>{const l=app.workspace.getLeaf(true);await l.openFile(app.vault.getAbstractFileByPath(n));window.v=l.view},note);
 await w.waitForFunction(()=>v?.editor?.doc);
 await delay(700);
 const coord=()=>w.evaluate(()=>v.editor.pageToClient(0,80,300));
 const approve=()=>w.locator('.hn-append-review .mod-cta').click();
 const addition={...ref(initial),add:[{id:'ai1',type:'annotation',text:'检查推导',x:80,y:165}]};
 const saved=async()=>await w.evaluate(async()=>{await v.flush();return [v.doc.pages[0].items.map(it=>it.id),v.doc.pages[0].strokes.length,v.dirty]});
 const before=await coord();
 const local=join(root,'HandNote/mcp-live-v2');
 const pristine=await readFile(join(vault,note));
 const altered=call('edit_note',addition,two,true);altered.catch(()=>{});
 await w.locator('.hn-append-review').waitFor();
 const slots=await readdir(local);
 assert.equal(slots.length,1);
 const req=join(local,slots[0],'request'),payload=await readFile(req,'utf8');
 await writeFile(req,payload.replace('ai1','ai2'));
 await w.locator('.hn-append-review').waitFor({state:'hidden'});
 await altered;
 await writeFile(req,payload,{flag:'wx'});
 await delay(700);
 assert.equal(await w.locator('.hn-append-review').count(),0);
 assert.deepEqual(await readFile(join(vault,note)),pristine);
 await rm(req,{force:true});
 console.log('modified request withdrawn and replay rejected');
 let p=call('edit_note',addition);p.catch(()=>{});
 await w.locator('.hn-append-review').waitFor();
 await call('edit_note',addition,two,true);
 await approve();
 const receipt=await p;
 console.log('saved',receipt.via,receipt.requestId,await saved());
 assert.equal(receipt.via,'editor');assert.equal(receipt.confirmation,'user');assert.equal(receipt.autoConfirmed,false);
 assert.deepEqual(before,await coord());
 await call('edit_note',addition,one,true);
 await w.evaluate(()=>v.editor.undo());
 assert.deepEqual((await saved())[0],['problem']);
 await w.evaluate(()=>v.editor.redo());
 assert.deepEqual((await saved())[0],['problem','ai1']);
 console.log('undo/redo, camera OK');
 const get=()=>call('get_objects',{note,page:1,strokes:true});
 const patch={...ref(await get()),add:[{type:'text',id:'withdrawn',text:'must not commit'}]};
 const original=await readFile(join(vault,note));
 const crash=two.callTool({name:'edit_note',arguments:patch});
 const failed=assert.rejects(crash);
 await w.locator('.hn-append-review').waitFor();
 assert.ok(two.serverPid);
 process.kill(two.serverPid);
 await failed;
 await w.locator('.hn-append-review').waitFor({state:'hidden'});
 assert.deepEqual(await readFile(join(vault,note)),original);
 const declined=call('edit_note',patch,one,true);
 await w.locator('.hn-append-review button').first().click();
 await declined;
 assert.deepEqual(await readFile(join(vault,note)),original);
 console.log('killed writer, stale claim and consent rejection OK');
 await w.evaluate(()=>v.editor.objects.editTextUnit(v.doc.pages[0].id,'ai1'));
 let input=w.locator('.hn-text-editor');
 await input.fill('正在输入的文字');
 await call('edit_note',patch,one,true);
 assert.equal(await input.inputValue(),'正在输入的文字');
 await input.blur();
 await saved();
 assert.ok((await get()).objects.some(it=>it.text==='正在输入的文字'));
 console.log('typing guard OK');
 const pos=await coord();
 // A pen intentionally held through an IPC round trip must stay ink, even on slow CI.
 await w.evaluate(()=>{v.editor.settings.holdToShape=false;v.editor.setTool('fountain');});
 const pen=await ctx.newCDPSession(w);
 const draw=async(type,dx)=>pen.send('Input.dispatchMouseEvent',{type,x:pos.x+dx,y:pos.y+dx/2,button:'left',buttons:type==='mouseReleased'?0:1,pointerType:'pen',force:0.6,clickCount:1});
 const edit=async()=>({...ref(await get()),add:[{type:'text',id:'ai2',x:80,y:220,text:'Second'}]});
 const arg=await edit();
 await draw('mousePressed',0);await draw('mouseMoved',22);
 assert(await w.evaluate(()=>v.editor.isWriting));
 await call('edit_note',arg,one,true);
 await draw('mouseMoved',45);await draw('mouseReleased',60);
 assert.equal((await saved())[1],1);
 const more=await edit();
 p=call('edit_note',more,one,true);p.catch(()=>{});
 await w.locator('.hn-append-review').waitFor();
 await draw('mousePressed',65);await draw('mouseMoved',90);await draw('mouseReleased',110);
 await approve();
 await p;
 console.log('after pen',await saved());
 const now=await get();
 console.log('MCP objects',now.objects.map(o=>o.type));
 assert.equal(now.objects.length,4);
 const rejectDelete=call('edit_note',{...ref(now),remove:['ai1']},one,true);
 await w.locator('.hn-append-review button').first().click();await rejectDelete;
 const page={...ref(now),appendPage:true,add:[{type:'text',text:'page two'}]};
 p=call('edit_note',page);p.catch(()=>{});
 await approve(); assert.equal((await p).pageCount,2);
 assert.deepEqual(before,await coord());
 console.log('page addition OK');
 const draft=async (id,n=note)=>({
   ...ref(await call('get_objects',{note:n,page:1})),note:n,add:[{id,type:'annotation',text:'检查 '+id,x:80,y:340}]
 });
 const appendWithPrompt=async (args,expected)=>{
   const pending=call('edit_note',args);pending.catch(()=>{});
   await approve();
   const r=await pending;
   assert.equal(r.confirmation,expected);
   assert.equal(r.autoConfirmed,false);
 };
 const expectError=async (args,code,c=one)=>{
   const r=await c.callTool({name:'edit_note',arguments:args});
   assert(r.isError);
   assert.equal(JSON.parse(r.content[0].text).code,code);
 };
 const open=async n=>{
   await w.waitForFunction(n=>!!app.vault.getAbstractFileByPath(n),n);
   await w.evaluate(async n=>{
     const leaf=app.workspace.getLeavesOfType('handnote-view').find(l=>l.view.file?.path===n)??app.workspace.getLeaf(true);
     await leaf.openFile(app.vault.getAbstractFileByPath(n));window.v=leaf.view;
   },n);
   await w.waitForFunction(()=>v.editor?.doc && !v.reviewingRecovery);
 };
 const dismiss=async()=>{await w.evaluate(()=>{v.leaf.detach()});await delay(400);};
 let review=w.locator('.hn-append-review');
 const beforeWait=await readFile(join(vault,note));
 const decision=await draft('timeout');
 let progress=[];
 const timeoutReply=one.callTool({name:'edit_note',arguments:decision},undefined,{onprogress:p=>progress.push(p.message)});
 await review.waitFor();
 const timed=await timeoutReply;
 assert(timed.isError);assert.equal(JSON.parse(timed.content[0].text).code,'CONFIRMATION_EXPIRED');
 assert(progress.some(m=>m.startsWith('WAITING_FOR_CONFIRMATION')));
 assert.deepEqual(await readFile(join(vault,note)),beforeWait);
 console.log('prompt progress, real 25s timeout, unchanged bytes OK');

 const pending=expectError(decision,'POLICY_CHANGED');pending.catch(()=>{});
 await review.waitFor();
 const queued=expectError(await draft('queued'),'POLICY_CHANGED');queued.catch(()=>{});
 await setMode('auto');await Promise.all([pending,queued]);
 await setMode('session');
 assert.deepEqual(await readFile(join(vault,note)),beforeWait);
 const sessionFirst=await draft('s1');
 await appendWithPrompt(sessionFirst,'session_granted');
 await expectError(sessionFirst,'ALREADY_APPLIED');
 const next=await call('edit_note',await draft('s2'));
 assert.equal(next.confirmation,'session');assert.equal(next.autoConfirmed,true);
 const other='other.handnote';
 await call('create_note',{note:other});await open(other);
 const separate=expectError(await draft('other',other),'USER_REJECTED');separate.catch(()=>{});
 await review.locator('button').first().click();await separate;
 await dismiss();await w.evaluate(async n=>{
   const l=app.workspace.getLeavesOfType('handnote-view').find(l=>l.view.file?.path===n);
   await app.workspace.setActiveLeaf(l,{focus:true});window.v=l.view;
 },note);
 await dismiss();await open(note);
 await appendWithPrompt(await draft('reopened'),'session_granted');
 await setMode('revoke');
 await appendWithPrompt(await draft('reapproved'),'session_granted');
 console.log('policy change during prompt, per-note session, reopen, revoke OK');

 await shutdown();await boot();
 review=w.locator('.hn-append-review');input=w.locator('.hn-text-editor');
 assert.equal(await w.evaluate(()=>app.plugins.plugins.handnote.appendMode),'session');
 await open(note);await appendWithPrompt(await draft('restart'),'session_granted');
 console.log('Obsidian restarted, session approval forgotten OK');
 await setMode('auto');
 const readonly=await connect([]);
 try {
   assert(!(await readonly.listTools()).tools.some(t=>t.name==='edit_note'));
   const r=await readonly.callTool({name:'edit_note',arguments:await draft('readonly')}).catch(()=>({isError:true}));
   assert(r.isError);
 } finally {await readonly.close();}
 const appendOnly=await connect(['--write']);
 try {
   await expectError({...ref(await get()),remove:['ai1']},'PERMISSION_DENIED',appendOnly);
 } finally {await appendOnly.close();}
 const auto=await draft('auto');
 const preAuto=await get();
 const strokes=preAuto.objects.filter(x=>x.type==='stroke');
 assert.equal(strokes.length,2);
 await expectError({...auto,pageRevision:'0'.repeat(64)},'REVISION_CHANGED');
 for(const patch of [{remove:['ai1']},{update:[{id:'ai1',text:'no'}]}]){
   const denied=expectError({...ref(preAuto),...patch},'USER_REJECTED');denied.catch(()=>{});
   await review.locator('button').first().click();await denied;
 }
 assert.deepEqual((await get()).objects,preAuto.objects);
 const previous=await coord();
 const added=await call('edit_note',auto);
 assert.equal(added.confirmation,'automatic');assert.equal(added.autoConfirmed,true);
 await expectError(auto,'ALREADY_APPLIED');
 await expectError({...auto,add:[{...auto.add[0],id:'stale'}]},'REVISION_CHANGED');
 const batch=await draft('auto2');batch.add.push({type:'formula',latex:'y=2',x:100,y:440,id:'auto3'});
 await call('edit_note',batch);
 assert.deepEqual(await coord(),previous);
 assert.equal(await review.count(),0);
 await w.evaluate(()=>v.editor.undo());
 assert.deepEqual((await saved())[0].slice(-1),['auto']);
 await w.evaluate(()=>v.editor.redo());
 assert.deepEqual((await saved())[0].slice(-2),['auto2','auto3']);
 assert.deepEqual((await get()).objects.filter(x=>x.type==='stroke'),strokes);
 console.log('read-only, edit restrictions, stale, duplicate, batch undo/redo, camera and ink OK');
 two=await connect();
 const simultaneous=await draft('race1');
 const race=await Promise.all([one,two].map((client,i)=>client.callTool({name:'edit_note',arguments:i?
   {...simultaneous,add:[{...simultaneous.add[0],id:'race2'}]}:simultaneous})));
 const winners=race.filter(r=>!r.isError).length;
 assert(winners<=1);
 assert.equal((await get()).objects.filter(x=>x.id.startsWith('race')).length,winners);
 console.log('concurrent clients OK, successful writes',winners);
 const busy=await draft('busy');
 await w.evaluate(()=>v.editor.objects.editTextUnit(v.doc.pages[0].id,'ai1'));
 await input.waitFor();
 // Termination during the auto-mode grace period must withdraw the request.

 const inFlight=async()=>{
   for(const id of await readdir(local))if((await readdir(join(local,id)).catch(()=>[])).includes('request'))return true;
   return false;
 };
 const originalBytes=await readFile(join(vault,note));
 const abandoned=two.callTool({name:'edit_note',arguments:busy});
 const stopped=assert.rejects(abandoned);
 for(let i=0;i<150 && !await inFlight();i++)await delay(40);
 assert(await inFlight());
 process.kill(two.serverPid);await stopped;
 for(let i=0;i<80 && await inFlight();i++)await delay(40);
 assert(!await inFlight());
 assert.deepEqual(await readFile(join(vault,note)),originalBytes);
 const abort=new AbortController();
 const cancelled=assert.rejects(one.callTool({name:'edit_note',arguments:busy},undefined,{signal:abort.signal}));
 for(let i=0;i<100 && !await inFlight();i++)await delay(40);
 assert(await inFlight());abort.abort();await cancelled;
 for(let i=0;i<80 && await inFlight();i++)await delay(40);
 assert(!await inFlight());
 assert.deepEqual(await readFile(join(vault,note)),originalBytes);
 console.log('auto approval crash and cancellation before apply OK');
 const start=Date.now();
 await expectError(busy,'EDITOR_BUSY');
 assert(Date.now()-start>=1900);
 assert(await input.isVisible());
 await input.press('Escape');await saved();
 const wait=await draft('resumed');
 await w.evaluate(()=>v.editor.objects.editTextUnit(v.doc.pages[0].id,'ai1'));
 await input.waitFor();
 const resume=call('edit_note',wait);resume.catch(()=>{});
 await w.waitForFunction(()=>!v.editor.acceptingAppend);
 await delay(650);await input.press('Escape');
 assert.equal((await resume).confirmation,'automatic');
 console.log('bounded busy and resume after unchanged input OK');
 const penAgain=await ctx.newCDPSession(w);
 const point=await coord();
 const event=(type,dx)=>penAgain.send('Input.dispatchMouseEvent',{type,x:point.x+dx,y:point.y,button:'left',buttons:type==='mouseReleased'?0:1,pointerType:'pen',force:.7,clickCount:1});
 await w.evaluate(()=>{v.editor.settings.holdToShape=false;v.editor.setTool('fountain')});
 const during=await draft('whileDrawing');
 await event('mousePressed',0);await event('mouseMoved',32);
 assert(await w.evaluate(()=>v.editor.isWriting));
 const outdated=expectError(during,'REVISION_CHANGED');outdated.catch(()=>{});
 await delay(450);await event('mouseReleased',55);await saved();await outdated;
 assert.equal((await saved())[1],3);
 assert(!(await get()).objects.some(o=>o.id==='whileDrawing'));
 const afterInk=await get();
 const penStroke=afterInk.objects.find(x=>x.type==='stroke');
 await expectError({...ref(afterInk),remove:[penStroke.id]},'PERMISSION_DENIED');
 assert.deepEqual((await get()).objects,afterInk.objects);
 await appendWithPrompt({...ref(await get()),update:[{id:'auto3',latex:'x=42',x:150,color:'#bb0000'}]},'user');
 assert.equal((await get()).objects.find(x=>x.id==='auto3').latex,'x=42');
 await appendWithPrompt({...ref(await get()),remove:['auto3']},'user');
 assert(!(await get()).objects.some(x=>x.id==='auto3'));
 await w.evaluate(()=>v.editor.undo());await saved();
 assert.equal((await get()).objects.find(x=>x.id==='auto3').latex,'x=42');
 await w.evaluate(()=>v.editor.redo());await saved();
 assert(!(await get()).objects.some(x=>x.id==='auto3'));
 console.log('manual edit/delete in auto mode and undo/redo OK');
 await setMode('ask');
 await appendWithPrompt(await draft('askAgain'),'user');
 console.log('pen revision guard, restoring always ask OK');
 await w.evaluate(async()=>await app.plugins.disablePlugin('handnote'));
 await delay(400);
 assert.equal((await call('edit_note',await edit())).via,'disk');
 assert.ok(!(await readdir(vault)).some(n=>/\.(open|lock|tmp)$/.test(n)));
 console.log('disabled editor fallback and cleanup OK');

 }
} finally {
 await one?.close();await two?.close();
 await shutdown();
 if(root.startsWith(join(home,'ui-'))) await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:300});
}
