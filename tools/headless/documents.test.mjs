import { test } from 'node:test';
import assert from 'node:assert/strict';
import {fixtures} from './live-fixtures.mjs';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, mkdtemp, symlink, link, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

await mkdir('build',{recursive:true});
const root=await mkdtemp(resolve('build/docs-'));
const bundle=resolve(root,'test.mjs');
await build({stdin:{contents:`export * from '../../src/storage/zip-store';export {connection} from '../../src/plugin/integration'`,
  resolveDir:process.cwd()},outfile:bundle,bundle:true,platform:'node',format:'esm',
  plugins:[{name:'mock',setup(b){b.onResolve({filter:/^obsidian$/},()=>({path:'mock',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const setIcon=0, Platform=0, FileSystemAdapter=0, Notice=0;'}))}}]});
const {storedZip,connection}=await import(pathToFileURL(bundle).href);
const dir=root+'/vault', backups=root+'/HandNote/mcp-backups-v1';
await mkdir(dir);
console.log('Document fixtures',dir);
const sha=data=>createHash('sha256').update(data).digest('hex');
const {bytes,source,archive,strokes,line,doc,md,packed,old,ink}=await fixtures(dir,storedZip);
async function using(flags,fn) {
  const client=new Client({name:'check',version:'1'});
  await client.connect(new StdioClientTransport({env:{...process.env,HANDNOTE_BACKUP_DIR:root},command:process.execPath,args:[resolve('dist/server.js'),'--vault',dir,...flags]}));
  try {
    const call=(name,args)=>client.callTool({name,arguments:args});
    const ok=async(name,args)=>{
      const res=await call(name,args);
      assert.ok(!res.isError,res.content[0]?.text?.slice(0,200));
      return {...JSON.parse(res.content[0].text),image:res.content[1]?.data};
    };
    await fn(ok,async(name,args)=>assert.ok((await call(name,args)).isError),client);
  } finally {await client.close();}
}
const ref=(note,meta)=>({note,revision:meta.revision,page:meta.page,pageRevision:meta.pageRevision});
test('setup escapes Unicode, spaces and shell punctuation',()=>{
  const v="X:\\课程 O'Brien\\$abc & 笔记";
  const config=JSON.parse(connection(true,'desktop',v,'edit')).mcpServers.handnote;
  assert.equal(config.command,'npx.cmd');
  assert.deepEqual(config.args,['-y','handnote-mcp@0.2.0','--vault64',Buffer.from(v).toString('base64url'),'--write','--edit']);
  assert.match(connection(false,'code',"/a'b",'write'),/'"'"'/);
  assert.match(connection(true,'codex','X:\\课程 笔记','read'),/npx.cmd -y handnote-mcp@0\.2\.0 --vault 'X:\\课程 笔记'$/);
  assert.equal(connection(false,'codex','/bad\nname','read'),undefined);
});
test('write scopes, conflict and original protections',async()=>{
  const note='新 课.handnote';
  await using([],async(_,fail)=>{await fail('create_note',{note});});
  await mkdir(root+'/outside');
  await symlink(root+'/outside',dir+'/linked','junction');
  await using(['--write'],async(ok,fail)=>{
    const a=await ok('create_note',{note,pages:2,add:[
      {id:'t',type:'text',text:'[[link]]'},{type:'formula',latex:'x^2'},
      {id:'q',type:'shape',kind:'ellipse',x:350},{type:'shape',kind:'arrow',from:'t',to:'q'},
      {type:'stroke',points:[10,20,50,60]},{type:'mindmap',text:'A',branches:['B']}]});
    for(const n of [note,'../bad.handnote','linked/bad.handnote','bad.md','.obsidian/test.handnote'])
      await fail('create_note',{note:n});
    const at=ref(note,a);
    await fail('edit_note',{...at,remove:['t']});
    await fail('edit_note',{...at,update:[{id:'t',text:'oops'}]});
    await fail('edit_note',{...at,appendPage:true,pageRevision:'0'.repeat(64)});
    const orig=await readFile(dir+'/'+note);
    await writeFile(dir+'/.'+note+'.lock','held');
    await fail('edit_note',{...at,appendPage:true});
    assert.deepEqual(await readFile(dir+'/'+note),orig);
    await unlink(dir+'/.'+note+'.lock');
    const b=await ok('edit_note',{...at,appendPage:true});
    assert.equal(b.pageCount,3);
    assert.deepEqual(await readFile(backups+'/'+b.backup),orig);
    await fail('edit_note',{...at,appendPage:true});
    await link(dir+'/'+note,dir+'/hard.handnote');
    await fail('edit_note',{...ref(note,b),appendPage:true});
  });
});
test('editing native items preserves unrelated content and explicitly detaches deleted targets',async()=>{
  const note='editable.handnote';
  await using(['--write','--edit'],async(ok,fail)=>{
    const a=await ok('create_note',{note,add:[
      {type:'text',id:'left',text:'alpha'},{type:'shape',kind:'rect',id:'right',x:300},
      {type:'shape',kind:'arrow',id:'edge',from:'left',to:'right'},
      {type:'image',id:'pic',image:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]});
    await fail('edit_note',{...ref(note,a),remove:['missing']});
    const b=await ok('edit_note',{...ref(note,a),update:[{id:'left',text:'beta',x:52,w:180,color:'#aa1122',bold:true},
      {id:'right',kind:'ellipse',fill:'#aaccdd'},{id:'edge',to:'pic'}]});
    const check=await ok('get_objects',{note,page:1});
    assert.equal(check.objects[0].text,'beta');
    assert.equal(check.objects[1].kind,'ellipse');
    assert.equal(check.objects[2].to.id,'pic');
    await ok('edit_note',{...ref(note,b),remove:['left']});
    const after=await ok('get_objects',{note,page:1});
    assert.equal(after.total,3);
    assert.equal(after.objects[1].from,undefined);
    assert.equal(after.objects[2].embedded,true);
    await ok('render_page',{note,page:1});
  });
});
test('offline PDF, original, combined, region, scan, rotation and lossless ZIP edits',async()=>{
  const note='exam.handnote', input={note,page:1};
  await using(['--write','--edit'],async(ok,fail)=>{
    const a=await ok('render_page',input);
    assert.match(a.pdf.runs[0].text,/right triangle/);
    const original=await ok('render_page',{...input,layer:'pdf'});
    assert.notEqual(a.image,original.image);
    assert.notEqual((await ok('render_page',{...input,layer:'ink'})).image,original.image);
    const scan=await ok('render_page',{note,page:2});
    assert.equal(scan.pdf.rotation,90);
    assert.equal(scan.pdf.hasText,false);
    const b=await ok('render_region',{...input,bbox:[10,20,200,150],scale:3});
    assert.deepEqual(b.pageToPixel,[3,0,0,3,-30,-60]);
    assert.equal((await ok('render_page',{note:'external.handnote',page:1})).image,a.image);
    await fail('edit_note',{...ref(note,a),remove:['ink0']});
    const saved=await ok('edit_note',{...ref(note,a),update:[{id:'eq',latex:'c=10',color:'#cc2233'}],add:[{type:'annotation',text:'10'}]});
    const next=await ok('get_objects',{note,page:1,strokes:true});
    assert.equal(next.objects[0].latex,'c=10');
    assert.equal(next.objects.filter(o=>o.type==='stroke').length,4);
    const stored=await readFile(dir+'/'+note);
    assert.deepEqual(stored.subarray(0,archive.length),archive);
    assert.deepEqual(await readFile(backups+'/'+saved.backup),archive);
    const json=JSON.parse(stored.toString('utf8',archive.length+30+Buffer.byteLength('handnote.json'),stored.indexOf(Buffer.from([80,75,7,8]),archive.length)));
    assert.equal(json.extra.future,42);
    assert.equal(json.pages[0].items[0].extra,123);
    assert.deepEqual(json.pages[0].strokes,strokes);
    assert.equal((await ok('render_page',input)).pdf.revision,source.sha256);
    await writeFile(dir+'/math.pdf','partial');
    await fail('render_page',{page:1,note:'external.handnote'});
    await writeFile(dir+'/math.pdf',bytes);
  });
});
test('Markdown context relocates anchors, rejects stale and ambiguous lines',async()=>{
  const note='lesson.handnote',args={note,page:1,strokes:true};
  await using(['--write'],async(ok,fail)=>{
    const a=await ok('get_objects',args);
    const file=dir+'/lesson.md', original=await readFile(file);
    assert.equal(a.markdown.anchors[0].line,3);
    const patch={...ref(note,a),markdownRevision:a.markdown.markdownRevision,add:[{type:'annotation',anchorId:'ink0',text:'10 m'}]};
    await writeFile(file,line+'\n'+line);
    await fail('edit_note',patch);
    const other=await ok('get_objects',args);
    assert.equal(other.markdown.anchors[0].status,'ambiguous');
    await fail('edit_note',{...patch,markdownRevision:other.markdown.markdownRevision});
    await writeFile(file,original);
    await ok('edit_note',patch);
    assert.deepEqual(await readFile(file),original);
  });
});

test('two writers, diverging offline edits, recovery and bounded backup history',async()=>{
  const note='parallel.handnote', file=dir+'/'+note, item={type:'text',id:'same',text:'start'};
  const versions=async()=> (await import('node:fs/promises')).readdir(backups).then(files=>files.filter(n=>n.endsWith('.bak')));
  await using(['--write','--edit'],async(ok,fail)=>{
    const base=await ok('create_note',{note,pages:2,add:[item,{type:'stroke',points:[12,13,90,80]}]});
    const second=await ok('get_objects',{note,page:2});
    const first=await readFile(file);
    const rival=JSON.parse(first);rival.pages[0].items[0].text='offline';
    const other=JSON.stringify(rival);await writeFile(file,other);
    await fail('edit_note',{...ref(note,base),update:[{id:'same',text:'overwrite'}]});
    await fail('edit_note',{...ref(note,second),add:[item]});
    assert.equal(await readFile(file,'utf8'),other);
    await writeFile(dir+'/parallel (sync conflict).handnote',other);
    await writeFile(file,first);
    await using(['--write'],async otherWriter=>{
      const edit={...ref(note,base),add:[{type:'annotation',text:'once'}]};
      const wins=await Promise.allSettled([ok('edit_note',edit),otherWriter('edit_note',edit)]);
      assert(wins.filter(w=>w.status==='fulfilled').length<=1);
      if(wins.every(w=>w.status==='rejected'))await ok('edit_note',edit);
      assert.equal((await ok('get_objects',{note,page:1})).objects.length,2);
    });
    const user=dir+'/.parallel.handnote.user.bak';await writeFile(user,'keep');
    let current=await ok('get_objects',{note,page:1});
    let original, prefix;
    for(let i=0;i<100;i++){
      original=await readFile(file);
      current=await ok('edit_note',{...ref(note,current),update:[{id:'same',text:String(i)}]});
      prefix=current.backup.split('-')[0];
    }
    const copies=(await versions()).filter(n=>n.startsWith(prefix+'-'));
    assert.equal(copies.length,3);
    const backup=await readFile(backups+'/'+current.backup);
    assert.deepEqual(backup,original);
    await writeFile(dir+'/recovered.handnote',backup,{flag:'wx'});
    const restored=await ok('get_objects',{note:'recovered.handnote',page:1,strokes:true});
    assert.equal(restored.objects.find(o=>o.id==='same').text,'98');
    assert.equal(restored.objects.filter(o=>o.type==='stroke').length,1);
    assert.equal(await readFile(user,'utf8'),'keep');
    assert.equal(await readFile(dir+'/parallel (sync conflict).handnote','utf8'),other);
    await writeFile(file,'{"format":');
    await fail('edit_note',{...ref(note,current),appendPage:true});
    assert.equal(await readFile(file,'utf8'),'{"format":');
    await writeFile(file,original);
    await ok('edit_note',{...ref(note,restored),update:[{id:'same',text:'replay'}]});
    assert.equal((await versions()).filter(n=>n.startsWith(prefix+'-')).length,3);
  });
});

test('native layout, blank optional fields, fixed sizes and measured limits',async()=>{
  const note='layout.handnote';
  await using(['--write','--edit'],async(ok,fail)=>{
    const saved=await ok('create_note',{note,width:850,height:1100,pages:3,add:[
      {type:'text',id:'body',x:40,y:30,text:'本节介绍力学基础和 Newton 定律，注意加速度方向。'.repeat(3)+'\nF = ma',font:'serif',size:18},
      {type:'text',id:'fixed',x:40,y:230,w:80,h:15,text:'Explicit width and height.'},
      {type:'formula',id:'fixedEq',x:410,y:230,latex:'x^2',size:18,w:100,h:26},
      {type:'formula',id:'eq',x:160,y:230,size:18,latex:'F=\\sqrt{m^2a^2}'},
      ...['','  ',null].map((label,i)=>({type:'shape',x:40+i*235,y:340,label,id:'box'+i})),
      {type:'shape',kind:'arrow',x:50,y:350,from:'box0',to:'box1',text:' '},
      {type:'mindmap',id:'map',x:40,y:430,w:540,text:'力学',branches:['惯性','动量','能量']},
      {type:'mindmap',id:'overflow',x:40,y:800,w:20,text:'请重新布局',branches:['长分支']}
    ]});
    const data=await ok('get_objects',{note,page:1,measure:true});
    const item=id=>data.objects.find(o=>o.id===id);
    assert.ok(item('body').declared.w>200 && item('body').layout.lines>=3);
    assert.ok(!item('body').layout.overflow && item('fixed').layout.overflow);
    assert.equal(item('fixed').declared.h,15);
    assert.equal(item('eq').layout.quality,'katex-layout');
    assert.ok(item('eq').declared.h>=2.25*18);
    assert.equal(item('eq').layout.visual.h,item('eq').declared.h);
    assert.equal(item('fixedEq').declared.h,26);
    assert.ok(item('map').layout.visual.w<=540);
    assert.ok(saved.layout.find(o=>o.id==='overflow').overflow);
    assert.ok(saved.layoutWarnings.some(w=>w.startsWith('overflow needs')));
    assert.equal(item('map').layout.mapLayout,saved.layout.find(o=>o.id==='map').mapLayout);
    assert.ok(data.objects.filter(o=>o.type==='shape').every(o=>o.layout.quality==='estimated'));
    for(const bad of [{type:'text',text:'  '},{type:'shape',w:0},{type:'shape',label:42},{type:'formula',latex:null}])
      await fail('edit_note',{...ref(note,data),add:[bad]});
    assert.equal((await ok('get_note_info',{note})).revision,saved.revision);
  });
});
test('FIFO crops, mixed PDFs, batch correspondence, budget, cancellation and recovery',async()=>{
  const note='crops.handnote';
  await writeFile(dir+'/'+note,JSON.stringify({...old,pages:[1,2,3].map(i=>({...old.pages[0],width:850,height:1100,id:'p'+i}))}));
  await using([],async(ok,fail,client)=>{
    const region=i=>({note,page:1,bbox:[10+i,20,175,100],scale:4});
    for(const n of [4,10]){
      const args=Array.from({length:n},(_,i)=>region(n*3+i));
      const results=await Promise.all(args.map(a=>ok('render_region',a)));
      assert.deepEqual(results.map(r=>r.region),args.map(a=>a.bbox));
      assert.ok(results.every(r=>r.image.startsWith('iVBOR') && !r.cacheHit));
      console.log('uncached crops',n,'[wait,render] ms',JSON.stringify(results.map(r=>[r.waitMs,r.renderMs])));
    }
    const mixed=await Promise.all([ok('render_page',{note:'exam.handnote',page:2}),fail('render_region',region(1000)),
      ok('render_page',{note,page:3}),ok('render_page',{note,page:2})]);
    assert.deepEqual([mixed[0].page,mixed[2].page,mixed[3].page],[2,3,2]);
    for(const [name,args,count] of [['render_page',{note,page:1,count:3},3],
      ['render_region',{note,page:1,regions:[region(1).bbox,region(2).bbox]},2]]){
      const r=await client.callTool({name,arguments:args});
      assert.equal(r.content.length,count+1);
      for(const [i,m] of JSON.parse(r.content[0].text).results.entries()){
        assert.equal(m.imageIndex,i+1);
        assert.equal(r.content[i+1].type,'image');
        assert.equal(m.path,note);
        assert.equal(m.page,args.regions?1:i+1);
        if(args.regions) assert.deepEqual(m.region,args.regions[i]);
      }
    }
    await fail('render_page',{note,page:1,count:3,scale:2});
    await fail('render_page',{note,page:1,count:5});
    const first=ok('render_page',{note:'exam.handnote',page:1});
    const ctrl=new AbortController();
    const aborted=client.callTool({name:'render_region',arguments:region(88)},undefined,{signal:ctrl.signal});
    setTimeout(()=>ctrl.abort(),10);
    await assert.rejects(aborted);
    await first;
    assert.ok(!(await ok('render_region',region(88))).cacheHit);
  });
});

test('bounded queue, timeout, renderer crash, cleanup and environment errors',async()=>{
  const out=resolve(root,'queue.mjs');
  await build({stdin:{contents:"export * from './queue';export {RenderSession} from './render';export {message} from './vault';export {space} from './safety';export {localMac,localFolder} from '../../src/storage/local-append'",
    resolveDir:process.cwd()},outfile:out,bundle:true,platform:'node',format:'esm',packages:'external'});
  const {ReadQueue,RenderSession,message,space,localMac,localFolder}=await import(pathToFileURL(out).href);
  await assert.rejects(space(root,Number.MAX_SAFE_INTEGER),/Insufficient free disk space/);
  assert.equal(localFolder({HOME:'/sample/Library/CloudStorage/Drive'}),undefined);
  const key=crypto.getRandomValues(new Uint8Array(32));
  const tag=await localMac(key,'{"scope":"append"}');
  assert.notEqual(tag,await localMac(key,'{"scope":"edit"}'));
  assert.notEqual(tag,await localMac(crypto.getRandomValues(new Uint8Array(32)),'{"scope":"append"}'));
  const signal=new AbortController().signal;
  const q=new ReadQueue(1,70,3000);
  const gate=Promise.withResolvers();
  const active=q.run(signal,()=>gate.promise);
  const waiting=q.run(signal,()=>assert.fail('expired'));
  await assert.rejects(q.run(signal,()=>{}),/Queue full/);
  await assert.rejects(waiting,/wait timed out/);
  gate.resolve();await active;
  const session=new RenderSession();
  try {
    await assert.rejects(session.use(signal,b=>b.close().then(()=>b.newPage())),/browser exited/);
    assert.equal(await session.use(signal,b=>b.isConnected()),true);
    await assert.rejects(new ReadQueue(1,100,150).run(signal,s=>session.use(s,async b=>{
      const tab=await b.newPage();await tab.evaluate(()=>new Promise(()=>{}));
    })),/Execution timed out/);
    assert.ok(!session.browser);
    assert.ok(await session.use(signal,b=>b.isConnected()));
  } finally {await session.close();}
  assert.match(message({code:'ERROR_CLOUD_FILE_PROVIDER_NOT_RUNNING'}),/cloud provider/);
  assert.match(message({code:'EACCES'}),/permissions/);
  assert.match(message({code:'ENOENT'}),/--vault/);
});
