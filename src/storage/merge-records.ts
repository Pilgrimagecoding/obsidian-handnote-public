import type { HandNoteDocument } from '../document/model';
import { isLine, type Item } from '../document/items';

// Wire records come from the already decoded document. Strokes stay opaque.
type RawItem = Record<string,unknown> & {id:string;label?:object;root?:object};
type Wire<T> = {version:number;pages:{strokes:unknown[];items?:T[]}[];assets?:unknown[]};

// Keep untouched raw samples, geometry, extensions and unreferenced resources.
// Callers replace modified items immutably and only append strokes or pages.
export function mergeRecords(encoded:string, rawDoc:unknown, old:HandNoteDocument, doc:HandNoteDocument) {
  const fresh = JSON.parse(encoded) as Wire<Item>;
  const {pages,assets,...header} = rawDoc as Wire<RawItem>;
  Object.assign(header,{version:Math.max(doc.version,fresh.version),modified:doc.modified,device:doc.device,revision:doc.revision});
  const rows = [JSON.stringify(header).slice(0,-1)+',','"pages":['];
  const records = (list:unknown[]) => list.map(v=>JSON.stringify(v)).join(',\n');
  for (const [i,p] of fresh.pages.entries()) {
    const {strokes,items:_,...base} = pages[i] ?? p;
    const oldItems = new Map(pages[i]?.items?.map(it=>[it.id,it]));
    const originals = new Map(old.pages[i]?.items.map(v=>[v.id,v]));
    const merged = p.items?.map((it:Item,j:number) => {
      const raw = oldItems.get(it.id);
      if (!raw) return it;
      if (originals.get(it.id) === doc.pages[i].items[j]) return raw;
      const result:Record<string,unknown> = {...raw,...it};
      if (it.type==='shape' && it.label && raw.label) result.label={...raw.label,...it.label};
      if (it.type==='mindmap' && raw.root) result.root={...raw.root,text:it.root.text};
      if (it.anchor && raw.anchor) result.anchor=raw.anchor;
      if (isLine(it)) { if (!it.from) delete result.from; if (!it.to) delete result.to; }
      return result;
    });
    rows.push(JSON.stringify(base).slice(0,-1)+',"strokes":[',
      records([...strokes,...p.strokes.slice(strokes.length)]));
    if (merged?.length) rows.push('],"items":[',records(merged));
    rows.push(']}'+(i+1<fresh.pages.length ? ',' : ''));
  }
  if (assets) rows.push('],"assets":[',records(assets));
  rows.push(']}');
  return rows.join('\n')+'\n';
}
