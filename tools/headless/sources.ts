import { anchorText, relocateLine } from '../../src/inkmd/anchor';
import type { StrokeAnchor, Page } from '../../src/document/model';
import { check, message, NoteError } from './vault';
import type { Note } from './core';

export async function pdfSource(note:Note, page:Page, signal?:AbortSignal) {
  const src = page.doc && note.doc.sources?.[page.doc.src];
  check(src?.kind === 'pdf' && page.doc && !page.board,'Only individual PDF pages have a supported underlay. Use layer=ink for annotations alone.');
  check(page.doc.n>=1 && page.doc.n<=src.pages && src.sha256,'Missing PDF fingerprint or invalid page mapping.');
  check(!src.entry || note.source.packed && src.containerId===note.doc.id,'Unbound PDF package.');
  const source=await note.vault.pdf(src.entry?note.source.path:src.path,src.size,src.sha256,src.entry,signal)
    .catch(e=>{throw e instanceof NoteError ? e : new NoteError('Cannot read PDF. '+message(e));});
  return {source,meta:{name:src.name,path:src.entry ? note.source.path : src.path,entry:src.entry,
    revision:src.sha256,page:page.doc.n,pages:src.pages}};
}

export async function markdown(note:Note, revision?:string) {
  const path=note.doc.annotates;
  check(path,'This note has no Markdown anchor source.');
  const source = await note.vault.read(path,'.md').catch(e=>{throw new NoteError('Markdown unavailable. '+message(e));});
  check(!revision || revision===source.revision,'Markdown changed. Read the source again.');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(source.bytes);
  const lines=text.split(/\r\n?|\n/);
  check(lines.length<=50000,'Markdown has too many lines.');
  const counts=new Map<string,number>();
  for (const line of lines) {
    const key=anchorText(line);
    counts.set(key,(counts.get(key) ?? 0)+1);
  }
  const doc={lines:lines.length,line:(n:number)=>({from:0,text:lines[n-1]})};
  function lineFor(anchor:StrokeAnchor) {
    const line=relocateLine(anchor,doc);
    const status=!anchor.text || anchorText(lines[line-1])!==anchor.text ? 'unresolved' :
      counts.get(anchor.text)!>1 ? 'ambiguous' : 'matched';
    return {status,oldLine:anchor.line,line:status==='matched'?line:undefined,
      nearby:status==='matched'?lines.slice(Math.max(0,line-2),line+1).map(s=>s.slice(0,512)):undefined};
  }
  return {path,revision:source.revision,text,lineFor};
}

export async function context(note:Note, objects:object[], start:number, revision?:string) {
  if (!note.doc.annotates) return;
  const md=await markdown(note,revision);
  let end=Math.min(start+32000,md.text.length);
  if (end<md.text.length && /[\ud800-\udbff]/.test(md.text[end-1])) end--;
  const anchors=objects.flatMap(o=>{
    const {id,anchor}=o as {id:string;anchor?:StrokeAnchor};
    return anchor ? [{id,...md.lineFor(anchor)}] : [];
  });
  return {path:md.path,markdownRevision:md.revision,text:md.text.slice(start,end),start,next:end<md.text.length?end:null,anchors};
}
