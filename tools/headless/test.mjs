import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, link, symlink, mkdtemp, unlink } from 'node:fs/promises';
import { YONG } from '../../tests/browser/handwriting.mjs';
import { execFileSync } from 'node:child_process';
import { randomInt, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { imageSize } from 'image-size';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

await mkdir('build', { recursive:true });
const root = await mkdtemp(resolve('build/run-'));
const zip = resolve(root, 'zip.mjs');
await build({ entryPoints:['../../src/storage/zip-store.ts'], outfile:zip, platform:'node', format:'esm', bundle:true });
const { storedZip } = await import(pathToFileURL(zip).href);
const dir = root + '/notes';
await mkdir(dir);
console.log('Test folder', root);
const base = JSON.parse(await readFile('../../tests/fixtures/v0.1-sample.handnote','utf8'));
const file = dir + '/sample.handnote', note = 'notes/sample.handnote';
const shapes = [
  [[9,1,4,0,1,4,0,12,2,18,6,19,10,16,11,7,9,1]],
  [[2,5,7,0,6,18]],
  [[1,4,5,0,10,2,10,6,1,18,11,18]],
  [[0,1,10,0,5,8,10,9,11,14,7,18,1,17]],
  [[8,0,0,12,12,11],[9,4,9,19]],
  [[11,0,2,0,1,8,7,7,10,9,10,14,7,18,1,17]],
  [[9,0,4,3,1,9,1,15,5,18,10,16,10,10,7,8,2,10]],
  [[0,1,11,0,4,18]],
  [[6,8,1,5,2,1,8,0,10,4,6,8,1,12,2,17,7,19,11,15,10,11,6,8]],
  [[10,8,5,10,1,7,2,2,7,0,10,3,10,9,6,18]],
];
const strokes = [];
function draw(x, y, scale, lines, color = '#294dc5') {
  for (const line of lines) {
    let px = 0, py = 0;
    const pts = [];
    for (let i = 0; i < line.length; i += 2) {
      const nx = Math.round((x + line[i]*scale)*100), ny = Math.round((y + line[i+1]*scale)*100);
      const n = i === 0 ? 1 : 5;
      for (let k = n; k > 0; k--) {
        const dx = Math.round((nx-px)/k), dy = Math.round((ny-py)/k);
        pts.push(dx,dy,i ? 0 : 710,8);
        px += dx; py += dy;
      }
    }
    const s = base.pages[0].strokes[0];
    strokes.push({ ...s, id:'s'+strokes.length, pts, color, params:{...s.params,width:scale*1.5,tapering:0,smoothing:0.1} });
  }
}
draw(36,92,2,[[1,0,14,18],[14,0,1,18],[22,9,35,9],[28,2,28,16]]);
draw(122,92,2,shapes[2]);
draw(158,92,2,[[0,6,13,6],[0,12,13,12]]);
draw(200,92,2,shapes[5]);
draw(45,195,3,[[0,12,15,0,28,13,0,12]],'#ac3022');
draw(330,106,2,[[0,6,22,6],[12,0,12,21],[3,6,3,16,21,16,21,6],[29,6,46,6],[38,1,38,12,31,19],[38,12,47,19]],'#171719');
const code = process.env.HANDNOTE_TEST_CODE ?? String(randomInt(100,1000));
assert.match(code,/^\d{3}$/);
for (let j=0; j<3; j++) draw(431+j*10,303,0.62,shapes[Number(code[j])]);
const common = { created:1, w:210, h:34, x:35, y:20 };
const page = { ...base.pages[0], id:'p1', strokes, width:600, height:360, items:[
  { ...common, id:'title', type:'text', text:'一次方程 · Solve for x', size:19 },
  { ...common, id:'equation', type:'formula', x:325, y:40, latex:'y=\\frac{1}{2}x^{2}', size:18, w:130, h:48 },
  { ...common, id:'arrow', type:'shape', kind:'arrow', a:[135,217], b:[249,217], strokeWidth:2.5 },
  { ...common, id:'box', type:'shape', x:262, y:195, w:110, h:44, kind:'rect', label:{ text:'Area', size:16 } },
  { ...common, id:'img', type:'image', x:490, y:70, w:25, h:25, natW:1, natH:1,
    src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
]};
const doc = { ...base, version:8, id:'synthetic', pages:[page,base.pages[1]] };
const src = JSON.stringify(doc);
const hash = createHash('sha256').update(src).digest('hex');
await writeFile(file,src);
await writeFile('build/latest-run.txt', root);
await writeFile(root+'/answer.json',JSON.stringify({code,formula:'x+2=5',relation:'triangle -> Area',native:page.items[1].latex}));
async function fixture(name, p) {
  await writeFile(root+'/'+name+'.handnote',JSON.stringify({...doc,pages:[p]}));
}
await fixture('board',{ ...page, board:{origin:[-100,-80],frames:[{id:'frame',width:120,height:65,x:-120,y:-80}]} });
const previous = strokes.length;
draw(35,45,1.5,YONG.map(path => path.flat()));
draw(225,45,1.5,YONG.map(path => path.flatMap(([x,y]) => [x - y * 0.27, y])));
const hanzi = strokes.splice(previous);
await fixture('characters',{ ...page, strokes:hanzi, items:[] });
await fixture('empty',{ ...page, strokes:[], items:[] });
await fixture('negative',{ ...page, board:{origin:[-200,-50],frames:[]}, strokes:[],
  items:[{...page.items[0],x:-200,y:-50,w:20,h:20}, {...page.items[0],id:'second',x:400,w:20,h:20}] });
await fixture('crowded',{ ...page, width:1200, height:1200, strokes:[], items:Array.from({length:400},(_,i) =>
  ({ ...page.items[0],id:'i'+i,x:60*(i%20),y:60*Math.floor(i/20),w:8,h:8 })) });
await fixture('rows',{ ...page, strokes:[], items:Array.from({length:320},(_,i) =>
  ({ ...page.items[0],id:'t'+i,x:20*(i%16),y:9*Math.floor(i/16),w:18,h:8 })) });
// An early yellow stroke outside the crop sets the color order for the two
// overlapping highlighters inside. Removing it would change the visible pixels.
const highlighter = (stroke, id, color) => ({ ...stroke, id, color, tool:'highlighter',
  params:{...stroke.params,width:9,opacity:0.5} });
const example = [highlighter(strokes[6],'h1','#ffff00'), highlighter(strokes[0],'h2','#00ffff'),
  highlighter(strokes[1],'h3','#ffff00'),strokes[2]];
await fixture('small-layer',{ ...page, strokes:example,items:[] });
await fixture('dense-layer',{ ...page, items:[], strokes:[
  ...example, ...Array.from({length:1200}, (_,i)=>({...strokes[6],id:'outside'+i})),
] });
await fixture('invalid-sample',{ ...page, strokes:[{...page.strokes[0],pts:[null,1,1,0]}] });
await writeFile(root+'/truncated.handnote',src.slice(0,-15));
await fixture('remote',{ ...page, items:[{...page.items[4],src:'https://invalid.invalid/a.png'}] });
await fixture('unknown',{ ...page, items:[{type:'future'}], unexpected:123 });
await fixture('svg',{ ...page, items:[{...page.items[4],src:'data:image/svg+xml;base64,PHN2Zy8+'}] });
await writeFile(root+'/broken.handnote','{"format":');
await writeFile(root+'/future.handnote',JSON.stringify({...doc,version:999}));
const pkg = await storedZip([{name:'handnote.json',blob:new Blob([JSON.stringify({...doc,pages:[{...page,doc:{src:'pdf',n:1}}]})])},
  {name:'sources/import.pdf',blob:new Blob(['Unread'])}]);
const bytes = Buffer.from(await pkg.arrayBuffer());
await writeFile(root+'/book.handnote',bytes);
bytes[100] ^= 4;
await writeFile(root+'/damaged.handnote',bytes);
await mkdir(root+'/.hidden');
await writeFile(root+'/.hidden/private.handnote',src);
await link(root+'/broken.handnote',root+'/hard.handnote');
await symlink(resolve('../../tests/fixtures'),root+'/linked','junction');

const cli = (...args) => JSON.parse(execFileSync(process.execPath,['dist/cli.js',...args],{stdio:'pipe'}));
test('CLI inspect, pages, raw extraction, old codec, no file overwrite', async () => {
  assert.equal(cli('inspect',file).revision,hash);
  assert.equal(cli('pages',file,'--limit','1').next,1);
  assert.ok(cli('extract',file,'--raw').objects.some(o=>o.samples?.length));
  assert.equal(cli('inspect','../../tests/fixtures/v0.1-sample.handnote').formatVersion,1);
  const output = root+'/cli.png';
  cli('render-region',file,'--bbox','420,290,54,40','--scale','8','--output',output);
  assert.deepEqual(imageSize(await readFile(output)).width,432);
  assert.throws(()=>cli('render',file,'--output',output));
});
test('regions keep whole rows, fit bounds, cap fragmentation and support negative coordinates', async () => {
  const plan = name => cli('regions',root+'/'+name+'.handnote').regions;
  assert.deepEqual(plan('empty'),[]);
  const negative = plan('negative');
  assert.equal(negative.length,2);
  assert.ok(negative[0].bbox[0] < -199 && negative[0].bbox[1] < -49);
  const crowded = plan('crowded');
  assert.ok(crowded.length > 1 && crowded.length <= 32);
  assert.equal(crowded.reduce((n,r) => n + r.items,0),400);
  const rows = plan('rows');
  assert.ok(rows.length > 1);
  let edge = 0;
  for (const {bbox:[x,y,w,h],items,scale} of rows) {
    assert.ok(x>=0 && y>=edge && w>0 && h>0 && x+w<=600 && y+h<=360);
    assert.ok(scale>0 && scale<=16 && Math.ceil(w*scale)*Math.ceil(h*scale)<=8000000);
    assert.equal(items%16,0);
    edge = y+h;
  }
  const layout = cli('regions',file);
  const out = root+'/numbered.png';
  assert.throws(()=>cli('render-region',file,'--region','r1','--output',out));
  const render = cli('render-region',file,'--region','r1','--revision',hash,'--output',out);
  assert.deepEqual(render.region,layout.regions[0].bbox);
  assert.equal(render.scale,layout.regions[0].scale);
  assert.equal(render.pageRevision,layout.pageRevision);
});
test('real stdio tools, read-only, revision, native content, PNGs and rejected inputs', async () => {
  const client = new Client({ name:'handnote-integration',version:'1' });
  const transport = new StdioClientTransport({command:process.execPath,args:[resolve('dist/server.js'),'--vault',root],
    env: Object.fromEntries(Object.entries(process.env).filter(([key])=>['HANDNOTE_CHROMIUM','HANDNOTE_BROWSER'].includes(key))) });
  await client.connect(transport);
  try {
    const list = await client.listTools();
    assert.deepEqual(list.tools.map(t => t.name).sort(), [
      'get_note_info', 'get_objects', 'get_page_overview', 'list_notes', 'render_page', 'render_region',
    ]);
    assert.ok(list.tools.every(t => t.annotations?.readOnlyHint && t.annotations.destructiveHint === false));
    for (const name of ['get_objects', 'render_region']) {
      const schema = list.tools.find(t => t.name === name).inputSchema.properties.bbox;
      assert.equal(schema.items.type, 'number');
      assert.equal(schema.minItems, 4);
      assert.equal(schema.maxItems, 4);
    }
    const call = (name,args) => client.callTool({name,arguments:args});
    const ok = async (name,args) => {
      const response = await call(name,args);
      assert.ok(!response.isError,JSON.stringify(response.content[0]).slice(0,1000));
      return [JSON.parse(response.content[0].text),response.content[1]];
    };
    const [files] = await ok('list_notes',{folder:'notes',limit:1});
    assert.deepEqual(files.notes.map(x=>x.path),[note]);
    assert.equal((await ok('list_notes',{since:Date.now()+1000000}))[0].total,0);
    const [info] = await ok('get_note_info',{note});
    for (const bbox of [[0,0,1], [0,0,1,1,1], [0,0,0,1], [0,0,1,-1]]) {
      assert.ok((await call('get_objects',{note,page:1,bbox})).isError);
    }
    assert.equal(info.pageCount,2); assert.equal(info.revision,hash);
    assert.match(info.pages[0].pageRevision,/^[0-9a-f]{64}$/);
    assert.equal(info.pages[0].counts.stroke,strokes.length);
    const input = {note,revision:hash,page:1};
    const [objs] = await ok('get_objects',input);
    assert.equal(objs.objects[0].text,page.items[0].text);
    assert.equal(objs.objects[1].latex,page.items[1].latex);
    assert.equal(objs.objects[3].text,'Area');
    assert.equal(objs.objects.length,5);
    const [marks] = await ok('get_objects',{...input,bbox:[420,290,54,40],strokes:true});
    assert.ok(marks.objects.length>=3 && marks.objects.every(o=>o.type==='stroke' && !o.samples));
    for (const path of ['../sample.handnote','C:/outside.handnote','file.md','.hidden/private.handnote','linked/v0.1-sample.handnote',
      'future.handnote','truncated.handnote','invalid-sample.handnote','damaged.handnote','hard.handnote','notes/sample.handnote:secret.handnote']) {
      assert.ok((await call('get_note_info',{note:path})).isError,path);
    }
    assert.ok((await call('get_note_info',{note,revision:'0'.repeat(64)})).isError);
    assert.ok((await ok('get_note_info',{note:'unknown.handnote'}))[0].warnings.length);
    assert.equal((await ok('get_note_info',{note:'book.handnote'}))[0].packed,true);
    for (const path of ['remote','svg','unknown','book']) assert.ok((await call('render_page',{note:path+'.handnote',page:1})).isError);
    assert.ok((await call('render_page',{...input,scale:16})).isError);
    assert.ok((await call('render_region',{...input,bbox:[0,0,1200,80]})).isError);
    const metrics = [];
    for (const [name,args,out] of [
      ['render_page',input,'page'],
      ['render_region',{...input,bbox:[420,290,54,40],scale:8,background:'ai'},'region'],
      ['get_page_overview',{note:'board.handnote',page:1},'overview'],
      ['render_page',{note:'characters.handnote',page:1,background:'neutral'},'characters'],
    ]) {
      const start = performance.now();
      const [meta,img] = await ok(name,args);
      assert.equal(img.type,'image'); assert.equal(img.mimeType,'image/png');
      const png = Buffer.from(img.data,'base64');
      const size = imageSize(png);
      assert.equal(size.width,meta.width); assert.equal(size.height,meta.height);
      assert.equal(meta.warnings.some(w=>w.includes('displayed as source')),false);
      if (out==='overview') assert.ok(meta.centersByRow && meta.bounds.x<0);
      if (out==='region') assert.deepEqual(meta.pageToPixel,[8,0,0,8,-3360,-2320]);
      metrics.push({out,ms:Math.round(performance.now()-start),bytes:png.length,width:size.width,height:size.height});
      await writeFile(root+'/'+out+'.png',png);
    }
    console.log(JSON.stringify({hash,metrics}));
    await writeFile(root+'/evidence.json',JSON.stringify({info,objs,metrics},null,2));
    const [overview] = await ok('get_page_overview',input);
    assert.deepEqual(overview.regions,cli('regions',file).regions);
    assert.equal(overview.pageRevision,info.pages[0].pageRevision);
    assert.equal(overview.regions.reduce((n,r)=>n+r.strokes,0),strokes.length);
    assert.equal(overview.regions.reduce((n,r)=>n+r.items,0),page.items.length);
    const r = overview.regions.find(({bbox:[x,y,w,h]})=>x<=431 && x+w>=456 && y<=303 && y+h>=312);
    assert.ok(r && r.strokes>=3);
    const [detail,first] = await ok('render_region',{...input,regionId:r.id});
    assert.equal(detail.cacheHit,false);
    assert.deepEqual(detail.region,r.bbox);
    assert.equal(detail.scale,r.scale);
    const [again,second] = await ok('render_region',{...input,bbox:r.bbox,scale:r.scale});
    assert.ok(again.cacheHit);
    assert.equal(second.data,first.data);
    assert.equal(again.regionId,undefined);
    assert.equal((await ok('render_region',{...input,regionId:r.id,background:'neutral'}))[0].cacheHit,false);
    const crop = {page:1,bbox:[20,75,105,75],scale:4};
    const [,small] = await ok('render_region',{note:'small-layer.handnote',...crop});
    const [,dense] = await ok('render_region',{note:'dense-layer.handnote',...crop});
    assert.equal(dense.data,small.data);
    for (const bad of [{...input},{note,page:1,regionId:r.id},{...input,regionId:'r98'},
      {...input,regionId:r.id,bbox:r.bbox},{...input,regionId:r.id,revision:'d'.repeat(64)}])
      assert.ok((await call('render_region',bad)).isError);
    assert.equal(await readFile(file,'utf8'),src);
  } finally {
    await client.close();
    await unlink(root+'/linked');
  }
});

test('cache checks revisions, current permissions, page data, referenced assets and the current path', async () => {
  const client = new Client({name:'cache-test',version:'1'});
  const transport = new StdioClientTransport({command:process.execPath,args:[resolve('dist/server.js'),'--vault',root],
    env:Object.fromEntries(Object.entries(process.env).filter(([key])=>['HANDNOTE_CHROMIUM','HANDNOTE_BROWSER'].includes(key)))});
  const evolving = structuredClone(doc);
  const img = evolving.pages[0].items[4];
  evolving.assets = [{id:'pixel',mime:'image/png',w:1,h:1,data:img.src.split(',')[1]}];
  img.src = 'asset:pixel';
  const note = 'changing.handnote', path = root+'/'+note;
  const save = () => writeFile(path, JSON.stringify(evolving));
  await save();
  await client.connect(transport);
  try {
    const call = args => client.callTool({name:'render_page',arguments:{note,page:1,...args}});
    async function read(hit, args = {}) {
      const result = await call(args);
      assert.ok(!result.isError,result.content[0].text.slice(0,150));
      const meta = JSON.parse(result.content[0].text);
      assert.equal(meta.cacheHit,hit);
      return { ...meta, png:createHash('sha256').update(result.content[1].data).digest('hex') };
    }
    const original = await read(false);
    assert.equal((await read(true)).png,original.png);
    await writeFile(root+'/copy.handnote',JSON.stringify(evolving));
    assert.equal((await read(false,{note:'copy.handnote'})).path,'copy.handnote');
    evolving.pages[1].width += 10;
    await save();
    assert.ok((await call({revision:original.revision})).isError);
    const sibling = await read(true);
    assert.notEqual(sibling.revision,original.revision);
    assert.equal(sibling.pageRevision,original.pageRevision);
    assert.equal(sibling.png,original.png);
    evolving.pages.reverse();
    await save();
    assert.equal((await read(true,{page:2})).page,2);
    evolving.pages.reverse();
    evolving.pages[0].items[0].text = 'Edited';
    await save();
    const changed = await read(false);
    assert.notEqual(changed.pageRevision,original.pageRevision);
    assert.notEqual(changed.png,original.png);
    evolving.assets[0].data = 'AAAA';
    await save();
    assert.ok((await call({})).isError);
    await unlink(path);
    assert.ok((await call({})).isError);
  } finally { await client.close(); }
});
