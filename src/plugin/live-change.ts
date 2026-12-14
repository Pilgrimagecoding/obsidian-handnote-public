import { currentLanguage } from '../ui/i18n';
import { validateItem } from '../document/codec';
import { isLine, detachMissing, resolveConnectors, type Item } from '../document/items';
import type { Page } from '../document/model';
import type { Request } from '../storage/local-append';

// Local proposals can describe items only. Reconstruct the page in the editor,
// never accept a caller's document, samples, resources or output path.
export function proposal(page:Page,r:Request) {
  if(![r.remove,r.update,r.items].every(Array.isArray) || r.items.length>100 || r.remove.length>100 ||
    (!r.items.length && !r.remove.length && !r.newPage)) return;
  const edit=!!(r.remove.length || r.update.length);
  if(r.scope!==(edit?'edit':'append') || (edit && (r.newPage || r.markdown))) return;
  const existing=new Map(page.items.map(it=>[it.id,it]));
  const taken=new Set([...page.strokes,...page.items].map(it=>it.id));
  const changed=[...r.remove,...r.update];
  if(new Set(changed).size!==changed.length || changed.some(id=>{
    const it=existing.get(id);
    return !it || it.type==='image' || it.g || it.anchor;
  })) return;
  const items:Item[]=[], replacements=new Map<string,Item>();
  for(const raw of r.items) {
    const warnings:string[]=[];
    const it=validateItem(raw,warnings);
    if(!it || raw.id!==it.id || warnings.length || !!it.anchor!==!!r.markdown || it.g || it.type==='image' ||
      ![raw.x,raw.y,raw.w,raw.h].every(Number.isFinite) || raw.w<0 || raw.h<0 ||
      !/^[a-zA-Z0-9_-]{1,96}$/.test(it.id)) return;
    if(r.update.includes(it.id)) {
      if(replacements.has(it.id) || existing.get(it.id)?.type!==it.type) return;
      replacements.set(it.id,it);
    } else if(taken.has(it.id)) return;
    taken.add(it.id);
    items.push(it);
  }
  if(replacements.size!==r.update.length) return;
  const after=page.items.filter(it=>!r.remove.includes(it.id)).map(it=>replacements.get(it.id)??it);
  after.push(...items.filter(it=>!replacements.has(it.id)));
  for(const it of items) if(isLine(it)) for(const ref of [it.from,it.to])
    if(ref && !after.some(v=>v.id===ref.id && !isLine(v))) return;
  return {items,removed:r.remove.map(id=>existing.get(id)!),after:edit?resolveConnectors(detachMissing(after)):after};
}

export function confirmChange(host:HTMLElement,request:Request,items:Item[],page:number,signal:AbortSignal,session=false,removed:Item[]=[]) {
    const {expires:deadline,newPage:fresh,update,scope}=request;
    return new Promise<boolean>(resolve=>{
      if(signal.aborted) return resolve(false);
      const zh=currentLanguage()==='zh';
      const box=host.createDiv({cls:'hn-append-review',attr:{role:'group'}});
      box.createEl('strong',{text:scope==='edit'?
        (zh?`第 ${page} 页 · 修改 ${update.length}，删除 ${removed.length}，新增 ${items.length-update.length}`:
          `Page ${page} · Update ${update.length}, delete ${removed.length}, add ${items.length-update.length}`):
        request.markdown?(zh?'追加至当前 Markdown 批注':'Append to these Markdown annotations'):zh?`本机 MCP 请求追加至第 ${page} 页${fresh?'（新页）':''} · ${items.length} 个对象`:
        `Local MCP · Append ${items.length} items to ${fresh?'new ':''}page ${page}`});
      if(session) box.createEl('p',{text:zh?
        '允许后，本机有写权限的 MCP 客户端可在此标签页继续追加。关闭手记或在 AI 集成中撤销授权即可结束。':
        'Allow write-enabled local MCP clients to keep adding in this tab until you close the note or revoke access in AI integration.'});
      box.createEl('pre',{text:[...removed,...items].map(it=>{
        const preview=it.type==='text'?it.text:it.type==='formula'?it.latex:
          it.type==='shape'?it.kind+' '+(it.label?.text??''):it.type==='mindmap'?
            [it.root.text,...it.root.children.map(c=>c.text)].join(' / '):it.type;
        const op=removed.includes(it)?(zh?'删除':'Delete'):update.includes(it.id)?(zh?'修改':'Update'):'+';
        const at=it.anchor?' ['+it.anchor.text+']':'';
        return `${op} ${it.id} (${Math.round(it.x)}, ${Math.round(it.y)})${at} ${preview}`;
      }).join('\n')});
      const finish=(accept:boolean)=>{
        window.clearTimeout(timer); signal.removeEventListener('abort',cancel); box.remove(); resolve(accept);
      };
      const cancel=()=>finish(false);
      const timer=window.setTimeout(cancel,Math.max(0,deadline-Date.now()));
      signal.addEventListener('abort',cancel,{once:true});
      box.createEl('button',{text:zh?'拒绝':'Reject'}).onclick=cancel;
      box.createEl('button',{cls:'mod-cta',text:scope==='edit'?(zh?'确认以上变更':'Confirm these changes'):session?(zh?'允许本次编辑会话':'Allow for this session'):(zh?'允许本次追加':'Allow this append')}).onclick=()=>finish(true);
    });
  }
