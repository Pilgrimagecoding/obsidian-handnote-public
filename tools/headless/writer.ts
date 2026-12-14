import { isDeepStrictEqual } from 'node:util';
import type { RenderSession } from './render';
import type { Measure } from './paint';
import type { Append } from '../../src/storage/local-append';
import { mergeRecords } from '../../src/storage/merge-records';
import { z } from 'zod';
import { imageSize } from 'image-size';
import { createDocument, createPage, defaultBackground, newId, ENGINE_VERSION, type Page, type HandNoteDocument } from '../../src/document/model';
import { resolveConnectors, detachMissing, isLine, moveItem, resizeItem, type Item } from '../../src/document/items';
import { validateItem, serializeDocument } from '../../src/document/codec';
import { DEFAULT_PEN_PARAMS } from '../../src/ink/presets';
import { fromTree } from '../../src/mindmap/model';
import { check, Vault, message, NoteError } from './vault';
import { readNote, parse, pageOf, type Note } from './core';
import { markdown, pdfSource } from './sources';

const coord = z.number().min(-100000).max(100000);
const length = z.number().positive().max(100000);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const font=z.enum(['sans','serif','mono','hand','kai','song','hei','rounded','arial','times','georgia','verdana','courier','chalk']);
const fields = {
  x:coord.optional(), y:coord.optional(), w:length.optional().describe('Omit for measured text width. For maps this is a target maximum.'), h:length.optional().describe('Omit to fit wrapped lines. Explicit dimensions stay fixed for text.'),
  text:z.string().max(19000).nullish().describe('Required for text, annotation and map root. Optional on shapes.'),
  label:z.string().max(2000).nullish().describe('Optional shape text. Blank or null means no label.'),
  font:font.optional(),
  latex:z.string().min(1).max(19000).regex(/\S/).optional().describe('Required for formula, without $ delimiters'), size:z.number().min(4).max(200).optional(),
  color:color.optional(), bold:z.boolean().optional(), italic:z.boolean().optional(),
  kind:z.enum(['rect','roundrect','diamond','ellipse','triangle','line','arrow','elbow','cuboid','cone','cylinder','pyramid']).optional(),
  fill:color.nullable().optional(), strokeWidth:z.number().min(0.1).max(40).optional(),
  from:id.nullable().optional().describe('Connector start object ID'), to:id.nullable().optional().describe('Connector end ID'),
};
const add = z.array(z.object({
  id:id.optional(), type:z.enum(['text','formula','annotation','shape','stroke','image','mindmap']),
  ...fields, points:z.array(coord).min(4).max(8000).optional().describe('Stroke polyline [x1,y1,x2,y2,...]'),
  image:z.string().max(3000000).optional().describe('Embedded PNG or JPEG data URL only'),
  branches:z.array(z.string().min(1).max(300).regex(/\S/)).max(80).optional(),
  anchorId:id.optional().describe('For Markdown, reuse an existing anchored stroke or item ID'),
}).strict()).max(100).default([]);
const note = z.string().min(1).max(1024).describe('New or existing vault-relative .handnote path');
const dimension = z.number().min(32).max(20000);
export const createSchema = {note, width:dimension.default(595), height:dimension.default(842),
  background:z.enum(['blank','ruled','grid','dots']).default('blank'), pages:z.number().int().min(1).max(100).default(1), add};
export const editSchema = {note, revision:digest, page:z.number().int().positive(), pageRevision:digest,
  appendPage:z.boolean().optional().describe('Add a new page at the end using the given page size. Any additions go there.'),
  markdownRevision:digest.optional(), add,
  update:z.array(z.object({id,...fields}).strict()).max(100).default([]), remove:z.array(id).max(100).default([])};
type Addition = z.infer<typeof add>[number];
type Create = z.infer<z.ZodObject<typeof createSchema>>;
type Edit = z.infer<z.ZodObject<typeof editSchema>>;

function item(a: Addition, key: string, old?: Item) {
  if(a.type==='shape') {
    check(!a.label?.trim() || !a.text?.trim(),'Shape label: supply text or label, not both. Omit both for a plain shape.');
    a={...a,text:a.text?.trim()?a.text:a.label?.trim()?a.label:undefined};
  } else {
    check(a.label===undefined,'label is only valid for shapes. Omit it.');
    check(a.text===undefined || a.text?.trim(),'text must be nonblank. Omit text for a shape without a label.');
  }
  check(!a.font || ['text','annotation','shape'].includes(a.type),'font is only supported on text, annotation or shape labels.');
  const {x=old?.x ?? 30, y=old?.y ?? 30, w=old?.w ?? 200, h=old?.h ?? 48} = a;
  const base = old ? {...old} : {id:key,x,y,w,h,created:Date.now()};
  if (old) {
    if (a.w !== undefined || a.h !== undefined) Object.assign(base,resizeItem(old,{x:old.x,y:old.y,w,h}));
    if (a.x !== undefined || a.y !== undefined) Object.assign(base,moveItem(base as Item,x-old.x,y-old.y,true));
  }
  check(a.latex === undefined || a.type === 'formula', 'Use latex only for formulas.');
  check(a.type === 'shape' || [a.kind,a.from,a.to,a.fill].every(v => v === undefined),'Expected shape fields on a shape.');
  check(!a.text || ['text','annotation','mindmap','shape'].includes(a.type),'Text requires a text box, shape or topic.');
  check(!a.branches || a.type==='mindmap','Only mind maps support branches.');
  check(!a.image || a.type==='image','Only images accept image data.');
  check(!a.points,'Only ink strokes accept points.');
  const data: Record<string,unknown> = {...base,type:a.type};
  const put = (values: Record<string,unknown>) => {
    for (const [k,v] of Object.entries(values)) if (v !== undefined) data[k] = v;
  };
  if (a.type === 'shape') {
    const shape = old?.type === 'shape' ? old : undefined;
    const kind = a.kind ?? shape?.kind ?? 'rect';
    const line = ['line','arrow','elbow','curve','polyline'].includes(kind);
    check(!shape || isLine(shape) === line,'Cannot turn a box into a connector or vice versa.');
    put({kind,stroke:a.color,strokeWidth:a.strokeWidth,fill:a.fill});
    if (line) {
      if (!shape) put({a:[x,y],b:[x+w,y+h]});
      if (a.from !== undefined) data.from = a.from ? {id:a.from,ax:1,ay:0.5} : null;
      if (a.to !== undefined) data.to = a.to ? {id:a.to,ax:0,ay:0.5} : null;
      check(!a.text,'Use a separate text box to label a connector.');
    } else {
      check(!a.from && !a.to && (a.text?.length ?? 0) <= 2000, 'Invalid shape label or attachment.');
      if (a.text || shape?.label) put({label:{...shape?.label,text:a.text ?? shape?.label?.text,size:a.size ?? shape?.label?.size,font:a.font ?? shape?.label?.font}});
    }
  } else if (a.type === 'text' || a.type === 'annotation') {
    check(a.text || old,'Supply text.');
    put({type:'text',font:a.font,color:a.color ?? (a.type === 'annotation' ? '#225ac4' : undefined),
      text:a.type === 'annotation' ? '[AI] '+a.text : a.text,size:a.size,bold:a.bold,italic:a.italic,
      autoWidth:old ? undefined : false});
  } else if (a.type === 'formula') {
    check(a.latex || old,'latex is required for formula. Supply a nonblank TeX expression.');
    put({latex:a.latex,color:a.color,size:a.size});
  }
  else if (a.type === 'image' && !old) {
    const image = /^data:image\/(png|jpeg);base64,([a-zA-Z0-9+/]+=*)$/.exec(a.image ?? '');
    check(image,'Supply an embedded PNG or JPEG.');
    const dim = imageSize(Buffer.from(image[2],'base64'));
    check(dim.type === (image[1] === 'jpeg' ? 'jpg' : 'png') && dim.width*dim.height <= 8000000 && Math.max(dim.width,dim.height)<=8192,'Invalid image.');
    put({src:image[0],natW:dim.width,natH:dim.height});
  } else if (a.type === 'mindmap') {
    check((a.text || old) && (a.text?.length ?? 0)<=300,'Supply a short mind map title.');
    if(old && a.branches) throw new NoteError('Branch replacement is unsupported. Edit the root text, position or dimensions.','LIVE_UNSUPPORTED');
    if (old?.type === 'mindmap') put({root:{...old.root,text:a.text ?? old.root.text}});
    else put({root:fromTree({text:a.text!,children:(a.branches ?? []).map(text => ({text,children:[]}))})});
  }
  const result = validateItem(data,[]);
  check(result,'Invalid native object. Check type and required content.');
  return result;
}

async function apply(page:Page, additions: Addition[], session:RenderSession, signal?:AbortSignal, edits?: Edit, md?: Awaited<ReturnType<typeof markdown>>) {
  const measure:Measure[]=[];
  function size(it:Item,a:Partial<Addition>,isNew:boolean) {
    if (it.type==='text' || it.type==='formula' || it.type==='mindmap' || it.type==='shape' && it.label) {
      const max=page.board ? 640 : Math.max(1,page.width-it.x-8);
      measure.push({item:it,autoW:isNew && a.w===undefined,autoH:isNew && a.h===undefined,
        maxWidth:it.type==='mindmap'?max:Math.min(640,max),fitMap:it.type==='mindmap' && (isNew || a.w!==undefined || a.h!==undefined)});
    }
    return it;
  }
  const existing = [...page.items,...page.strokes];
  const ids = new Set(existing.map(v=>v.id));
  check(ids.size === existing.length,'Ambiguous existing IDs.');
  const changed = new Set<string>();
  for (const patch of [...(edits?.update ?? []),...(edits?.remove ?? []).map(id=>({id}))]) {
    check(!changed.has(patch.id) && ids.has(patch.id),'update/remove requires each existing ID once. Read get_objects for valid IDs.');
    check(page.items.some(it=>it.id===patch.id),'Freehand strokes cannot be modified or removed.','PERMISSION_DENIED');
    changed.add(patch.id);
  }
  if (changed.size) {
    page.items = detachMissing(page.items.filter(it => !edits!.remove.includes(it.id)).map(it => {
      const patch = edits!.update.find(u=>u.id===it.id);
      return patch ? size(item({...patch,type:it.type},it.id,it),patch,false) : it;
    }));
  }
  for (const [index,a] of additions.entries()) {
    if(['text','annotation','mindmap'].includes(a.type)) check(a.text?.trim(),`add[${index}].text is required and must contain non-whitespace characters.`);
    if(a.type==='formula') check(a.latex,`add[${index}].latex is required. Supply a TeX expression.`);
    const key = a.id ?? newId('ai');
    check(!ids.has(key),`add[${index}].id already exists. Inspect get_objects, then omit id or choose a unique ID.`,'DUPLICATE_ID');
    ids.add(key);
    changed.add(key);
    const anchor = a.anchorId && existing.find(it => it.id === a.anchorId)?.anchor;
    check(!md || anchor && md.lineFor(anchor).status === 'matched','Use an unambiguous existing Markdown anchorId.');
    check(md || !a.anchorId,'Only Markdown notes use anchorId.');
    if (a.type === 'stroke') {
      check(a.label===undefined && a.text===undefined && a.latex===undefined && !a.branches && !a.image && !a.kind,'Stroke accepts points, color and strokeWidth. Omit label and non-ink fields.');
      const pts = a.points;
      check(pts && !(pts.length%2),'Provide x,y pairs.');
      page.strokes.push({id:key,tool:'fountain',engine:ENGINE_VERSION,created:Date.now(),color:a.color ?? '#225ac4',
        params:{...DEFAULT_PEN_PARAMS.fountain,width:a.strokeWidth ?? 2},zoom:1,hasPressure:false,anchor:anchor || undefined,
        samples:Array.from({length:pts.length/2},(_,i)=>({x:pts[2*i],y:pts[2*i+1],p:0.5,t:i*8}))});
    } else {
      const it = size(item(a,key),a,true);
      if (anchor) it.anchor = anchor;
      page.items.push(it);
    }
  }
  const layout=await session.measure(measure,signal);
  for(const [i,box] of layout.entries()) {
    const {item,autoW,autoH,fitMap}=measure[i];
    if(autoW || fitMap) item.w=box.w;
    if(autoH || fitMap) item.h=box.h;
    if(fitMap && item.type==='mindmap' && box.scale && box.mapLayout) {
      item.scale=box.scale;
      item.layout=box.mapLayout;
    }
    check(item.w>0 && item.h>0 && item.w<=100000 && item.h<=100000, 'Measured size exceeds the object limit. Split the content.');
  }
  const resolved = resolveConnectors(page.items);
  page.items = resolved.map((it,index) => {
    if (!changed.has(it.id) && !edits?.update.length) return page.items[index];
    if (isLine(it)) for (const ref of [it.from,it.to]) {
      check(!ref || page.items.some(v=>v.id===ref.id && !isLine(v)), 'Connector must target existing non-connector items.');
    }
    return it;
  });
  const warnings=layout.filter(box=>box.overflow).map(box=>
    `${box.id} needs ${Math.ceil(box.required!.w)} × ${Math.ceil(box.required!.h)}. Enlarge the area or shorten the content before placing adjacent objects.`);
  return {ids:[...changed],layout,layoutWarnings:warnings};
}

// Use the native codec for new data. Overlay changes on original records to keep
// extension fields, unreferenced assets and every pre-existing sample and geometry.
function encode(doc: HandNoteDocument, prior?:Note) {
  doc.revision++;
  doc.device='handnote-mcp';
  doc.modified=Date.now();
  const encoded = serializeDocument(doc);
  if (!prior) return Buffer.from(encoded);
  return Buffer.from(mergeRecords(encoded,prior.raw,prior.doc,doc));
}

async function prepare(vault: Vault, args: Create|Edit, allowEdit: boolean, session:RenderSession, signal?:AbortSignal) {
  let prior: Note|undefined, doc: HandNoteDocument, index=0, edits: Edit|undefined;
  let md: Awaited<ReturnType<typeof markdown>>|undefined;
  let recheck: (()=>Promise<void>)|undefined;
  if ('revision' in args) {
    prior = await readNote(vault,args.note,args.revision);
    check(!prior.incomplete.size && prior.raw.id && prior.raw.id===prior.doc.id &&
      Number.isSafeInteger(prior.doc.revision+1) && prior.raw.annotates===prior.doc.annotates &&
      prior.doc.pages.every((p,i)=>p.strokes.every((s,j)=>s.id===prior!.raw.pages[i].strokes[j].id) &&
        p.items.every((it,j)=>it.id===prior!.raw.pages[i].items[j].id)), 'Repair this note in HandNote first.');
    if (prior.source.packed) {
      const names = new Set(prior.entries.map(e=>e.name));
      for (const source of prior.raw.sources ?? []) for (const entry of [source.entry,source.layoutEntry]) {
        check(!entry || source.containerId===prior.doc.id && names.has(entry),'A package asset is missing or unbound.');
      }
    }
    const {page,meta} = pageOf(prior,args.page);
    check(meta.pageRevision===args.pageRevision,'Page revision changed. Read info again.','REVISION_CHANGED');
    check(args.add.length || args.update.length || args.remove.length || args.appendPage,'Empty edit.');
    check(!(args.update.length || args.remove.length) || (allowEdit && !args.appendPage),'Existing objects require explicit --edit and an existing page.','PERMISSION_DENIED');
    doc = {...prior.doc,pages:[...prior.doc.pages]};
    if (doc.annotates) {
      check(!args.appendPage && args.markdownRevision,'Pass current markdownRevision from get_objects.');
      md = await markdown(prior,args.markdownRevision);
      recheck = async () => { await markdown(prior!,args.markdownRevision); };
    } else if (page.doc && !args.appendPage) {
      recheck = async () => { await (await pdfSource(prior!,page,signal)).source.close(); };
      await recheck();
    }
    if (args.appendPage) {
      check(!page.board,'Whiteboards cannot have sibling pages.');
      index=doc.pages.length;
      doc.pages.push(createPage(page.width,page.height,defaultBackground(page.background.kind)));
    } else {
      index=args.page-1;
      edits=args;
      doc.pages[index]={...page,items:[...page.items],strokes:[...page.strokes]};
    }
  } else doc=createDocument({...args,background:defaultBackground(args.background)});
  const {ids,layout,layoutWarnings}=await apply(doc.pages[index],args.add,session,signal,edits,md);
  const bytes=encode(doc,prior);
  check(bytes.length<=33554432,'Note exceeds 32 MiB.');
  const expected=parse(bytes);
  check(!expected.incomplete.size,'Output failed validation.');
  let live:Append|undefined;
  if(prior && 'revision' in args) {
    const from=prior.doc.pages[args.page-1];
    const update=args.update.map(v=>v.id), remove=args.remove;
    const modifying=update.length+remove.length>0;
    if(!from.board && !args.add.some(v=>v.type==='stroke'||v.type==='image') &&
       (!from.doc || (prior.source.packed && !args.appendPage)) &&
       (!md || !modifying && !args.appendPage) && (!modifying || allowEdit)) {
      live={pageId:from.id,items:doc.pages[index].items.filter(it=>ids.includes(it.id)),
        newPage:args.appendPage ? doc.pages[index].id : undefined, packed:prior.source.packed,
        scope:modifying?'edit':'append',update,remove,markdown:md?.revision,
        anchors:md?args.add.map(v=>v.anchorId!):undefined};
    }
  }
  return {bytes,expected:expected.doc.pages[index].items,revision:prior?.source.revision,recheck,live,index,ids,layout,layoutWarnings,pageId:doc.pages[index].id};
}

export async function write(vault: Vault, args: Create|Edit, allowEdit: boolean, session:RenderSession, signal?:AbortSignal, attempt?:{started:number;waiting?:()=>void}) {
  const {bytes,expected,revision,recheck,live,index,ids,layout,layoutWarnings,pageId}=await prepare(vault,args,allowEdit,session,signal)
    .catch(e=>{ throw new NoteError('No write. '+message(e),e instanceof NoteError?e.code:undefined); });
  const {backup,receipt}=await vault.commit(args.note,bytes,revision,recheck,live && {...live,started:attempt?.started},signal,attempt?.waiting);
  const saved=await readNote(vault,args.note).catch(()=>{
    throw new NoteError('Save could not be reread. Inspect revision and IDs before retrying: '+ids.join(', '),'OUTCOME_UNKNOWN');
  });
  if(receipt && live) {
    const actual=saved.doc.pages[index];
    const items=new Map(actual?.items.map(it=>[it.id,it]));
    check((!receipt.verifiedDigest || receipt.verifiedDigest===saved.source.revision) && actual?.id===pageId && live.remove.every(id=>!items.has(id)) &&
      expected.every(it=>!ids.includes(it.id) || isDeepStrictEqual(items.get(it.id),it)),
      'Editor saved but verification failed. Inspect IDs before retrying: '+ids.join(', '),'OUTCOME_UNKNOWN');
  }
  return {meta:{...pageOf(saved,index+1).meta,ids,pageCount:saved.doc.pages.length,layout,layoutWarnings,backup,...receipt,via:receipt?'editor':'disk'}};
}
