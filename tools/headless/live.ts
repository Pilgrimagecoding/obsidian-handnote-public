import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { localMac, lifetime, localFolder, requestLimit, type Append, type Request } from '../../src/storage/local-append';
import { check, NoteError } from './vault';

const fallback='Enable collaboration on open notes in HandNote 0.13.0 or later and use MCP 0.3.0. This editor cannot accept a live edit. Save and close the note, finish sync and reread before retrying.';

// The marker is never a grant. Require a live private local inbox and a matching
// one-shot answer. Only the editor can commit. Never fall through to rename.
export async function askEditor(root:string, session:string, lock:string, revision:string, append:Append, signal?:AbortSignal, waiting?:()=>void, readBack?:()=>Promise<string>):
  Promise<{requestId:string;confirmation:string;autoConfirmed:boolean;verifiedDigest?:string}> {
  const base=localFolder({HOME:homedir(),LOCALAPPDATA:process.env.LOCALAPPDATA ||
    (process.platform==='win32'?path.join(homedir(),'AppData','Local'):undefined)});
  check(base && /^[0-9a-f-]{36}$/.test(session),fallback);
  const dir=path.join(base,session);
  const stat=await lstat(dir).catch(()=>null);
  check(stat?.isDirectory() && !stat.isSymbolicLink() &&
    (!process.getuid || (stat.uid===process.getuid() && !(stat.mode&0o077))),fallback);
  const real=await realpath(dir), rel=path.relative(root,real);
  check(!path.relative(real,path.resolve(dir)) && (rel.startsWith('..'+path.sep)||path.isAbsolute(rel)),fallback);
  const secret=path.join(dir,'key');
  const info=await lstat(secret).catch(()=>null);
  check(info?.isFile() && info.nlink===1 && info.size===32 &&
    (!process.getuid || (info.uid===process.getuid() && !(info.mode&0o077))),fallback,'LIVE_UNSUPPORTED');
  const key=new Uint8Array(await readFile(secret));
  check(key.length===32,fallback);
  const id=lock.slice(-41,-5), expires=Date.now()+lifetime;
  const request:Request={...append,id,revision,expires,lock};
  const body=JSON.stringify(request);
  const payload=await localMac(key,body)+body;
  check(Buffer.byteLength(payload)<=requestLimit,'Live append exceeds 256 KiB. Split the request.');
  const tmp=path.join(dir,'sending'), file=path.join(dir,'request'), reply=path.join(dir,'reply');
  const proof=path.join(dir,'prepared');
  const uncertain='Editor outcome unknown. Inspect get_note_info and get_objects before retrying. Request '+id+' IDs '+append.items.map(i=>i.id).join(', ');
  signal?.throwIfAborted();
  // The exclusive claim rules out another live writer. Recover the fixed slot
  // left by a client killed before rename or after the editor replied.
  for(const stale of [tmp,reply,proof]) await unlink(stale).catch((e:NodeJS.ErrnoException)=>{
    if(e.code!=='ENOENT') throw new NoteError(fallback);
  });
  check(!await lstat(file).catch(()=>null),'Previous editor request still pending. Wait for it to clear and reread.');
  async function verified(file:string) {
    const s=await lstat(file);
    check(s.isFile() && s.nlink===1 && s.size<256,uncertain,'OUTCOME_UNKNOWN');
    const signed=await readFile(file,'utf8');
    check(signed.slice(0,64)===await localMac(key,signed.slice(64)),uncertain,'OUTCOME_UNKNOWN');
    const response=JSON.parse(signed.slice(64));
    check(response.id===id,uncertain,'OUTCOME_UNKNOWN');
    return response;
  }
  // The one-shot ID binds this editor session and request. A matching digest
  // must cover the complete postimage, not just matching text or object IDs.
  const reconcile=async()=>{
    if(!readBack) return;
    const {outcome,digest}=await verified(proof);
    if(outcome==='prepared' && typeof digest==='string' && /^[a-f0-9]{64}$/.test(digest) &&
       digest!==revision && await readBack()===digest)
      return {requestId:id,confirmation:'user',autoConfirmed:false,verifiedDigest:digest};
  };
  let notified=false, dispatched=false, probeAt=0;
  try {
    await writeFile(tmp,payload,{flag:'wx',mode:0o600});
    await rename(tmp,file);
    dispatched=true;
    while (Date.now()<expires+2500) {
      await delay(90);
      if (signal?.aborted) throw new NoteError(uncertain,'OUTCOME_UNKNOWN');
      if(readBack && !probeAt && await lstat(proof).catch(()=>null)) probeAt=Date.now()+500;
      if(probeAt && Date.now()>=probeAt) {
        probeAt=Infinity;
        const recovered=await reconcile().catch(()=>undefined);
        if(recovered) return recovered;
      }
      const s=await lstat(reply).catch(()=>null);
      if (!s) {
        if(!await lstat(file).catch(()=>null)) throw new NoteError(uncertain,'OUTCOME_UNKNOWN');
        continue;
      }
      const {outcome,confirmation='user'}=await verified(reply);
      if(outcome==='waiting') {
        if(!notified) waiting?.();
        notified=true;
        if(!await lstat(file).catch(()=>null)) throw new NoteError(uncertain,'OUTCOME_UNKNOWN');
        continue;
      }
      if(outcome==='saved' && ['user','session_granted','session','automatic'].includes(confirmation))
        return {requestId:id,confirmation,autoConfirmed:confirmation==='session'||confirmation==='automatic'};
      switch(outcome) {
        case 'not_applied': throw new NoteError('Editor could not begin saving. No change applied. Check storage and reread.','NOT_APPLIED');
        case 'busy': throw new NoteError('Editor busy. Finish input and let autosave complete before rereading.','EDITOR_BUSY');
        case 'changed': throw new NoteError('Revision changed. Read the note and page again.','REVISION_CHANGED');
        case 'rejected': throw new NoteError('User declined. Do not retry without permission.','USER_REJECTED');
        case 'expired': throw new NoteError('Confirmation expired. Reread before requesting approval again.','CONFIRMATION_EXPIRED');
        case 'policy_changed': throw new NoteError('Approval settings changed. Reread and request again.','POLICY_CHANGED');
        case 'unsupported': throw new NoteError('This addition is not supported in the open editor.','LIVE_UNSUPPORTED');
        default: throw new NoteError(uncertain,'OUTCOME_UNKNOWN');
      }
    }
    throw new NoteError(uncertain,'OUTCOME_UNKNOWN');
  } catch(error) {
    if(!dispatched || (error instanceof NoteError && error.code!=='OUTCOME_UNKNOWN')) throw error;
    const recovered=await reconcile().catch(()=>undefined);
    if(recovered) return recovered;
    throw new NoteError(uncertain,'OUTCOME_UNKNOWN');
  } finally {
    for(const name of [tmp,file,reply,proof]) await unlink(name).catch(()=>{});
  }
}
