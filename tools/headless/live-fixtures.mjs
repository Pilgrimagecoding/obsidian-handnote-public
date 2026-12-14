import { PDFDocument, degrees } from 'pdf-lib';
import { createHash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
export async function fixtures(dir,storedZip) {
const sha=data=>createHash('sha256').update(data).digest('hex');
const pdf=await PDFDocument.create();
pdf.addPage([600,360]).drawText('For a right triangle, legs are 6 and 8. Find the hypotenuse.',{x:30,y:300,size:16});
const scan=pdf.addPage([360,600]);
scan.setRotation(degrees(90));
const png=await pdf.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
for (let i=0;i<3;i++) scan.drawImage(png,{x:80,y:60+i*90,width:45,height:55});
const bytes=await pdf.save();
const source={id:'pdf',name:'math.pdf',path:'math.pdf',kind:'pdf',size:bytes.length,sha256:sha(bytes),pages:2,imported:1};
const old=JSON.parse(await readFile('../../tests/fixtures/v0.1-sample.handnote','utf8'));
const ink=old.pages[0].strokes[0];
const paths=[[[40,96],[56,77],[55,116]],[[78,77],[66,82],[64,103],[72,117],[84,114],[88,94],[84,78],[78,77]],
  [[106,84],[112,76],[126,78],[128,86],[117,99],[117,104]],[[117,112],[117,116]]];
const strokes=paths.map((path,i)=>({...ink,id:'ink'+i,params:{...ink.params,width:3},color:'#bc3131',
  pts:path.flatMap(([x,y],j)=>[(x-(path[j-1]?.[0]??0))*100,(y-(path[j-1]?.[1]??0))*100,j?0:650,8])}));
const page={...old.pages[0],id:'p1',width:600,height:360,strokes,items:[
  {type:'formula',id:'eq',x:220,y:90,w:215,h:42,size:20,latex:'c^2=a^2+b^2',extra:123}],doc:{src:'pdf',n:1}};
const doc={...old,id:'exam',version:8,extra:{future:42},pages:[page,{...page,items:[],id:'p2',doc:{src:'pdf',n:2}}],sources:[source]};
await writeFile(dir+'/math.pdf',bytes);
await writeFile(dir+'/external.handnote',JSON.stringify(doc));
const packed={...doc,sources:[{...source,entry:'sources/math.pdf',path:'exam.handnote',containerId:doc.id}]};
const archive=Buffer.from(await (await storedZip([{name:'handnote.json',blob:new Blob([JSON.stringify(packed)])},
  {name:packed.sources[0].entry,blob:new Blob([bytes])},{name:'sources/extra.dat',blob:new Blob(['keep'])}])).arrayBuffer());
await writeFile(dir+'/exam.handnote',archive);
const line='一辆小车以每秒 2 米的恒定速度行驶 5 秒，求路程。';
const md={...old,id:'md',version:5,annotates:'lesson.md',pages:[{...page,doc:undefined,items:[],
  strokes:strokes.map(s=>({...s,a:{l:2,t:line,y:80}}))}]};
await writeFile(dir+'/lesson.md','# 课堂\n新增内容\n'+line+'\n下一题');
await writeFile(dir+'/lesson.handnote',JSON.stringify(md));
return {bytes,source,archive,strokes,line,doc,md,packed,old,ink};
}
