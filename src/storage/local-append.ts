import type { Item } from '../document/items';

// Never exchange edits through the vault. Session names come from the per-view
// marker, not a caller-supplied note path. Only same-user desktop processes.
export function localFolder(env:Record<string,string|undefined>) {
  const base=env.LOCALAPPDATA || (env.HOME && env.HOME+'/.local/state');
  if (!base || !/^(?:[a-z]:[\\/]|\/)/i.test(base)) return;
  if (/(?:^|[\\/])(?:OneDrive[^\\/]*|Dropbox|Google Drive|iCloud Drive|CloudStorage|Mobile Documents)(?:[\\/]|$)/i.test(base)) return;
  return base.replace(/[\\/]$/,'')+'/HandNote/mcp-live-v2';
}
export const requestLimit=256*1024;
export const lifetime=25000;
export type Append = {
  pageId:string; items:Item[]; newPage?:string; started?:number;
  scope:'append'|'edit'; update:string[]; remove:string[];
  packed:boolean; markdown?:string; anchors?:string[];
};
// One random key per live view. It never goes in the vault, command line or replies.
// This authenticates the envelope, not other programs running as the same OS user.
export async function localMac(key:Uint8Array<ArrayBuffer>, body:string) {
  const k=await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',k,new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function shaText(s:string) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function waitForInput(ms:number,ready:()=>boolean,signal:AbortSignal) {
  const until=performance.now()+ms;
  while(!ready()) {
    const left=until-performance.now();
    if(signal.aborted || left<=0) return false;
    await new Promise(resolve=>setTimeout(resolve,Math.min(80,left)));
  }
  return !signal.aborted;
}
export type Request = Append & { id:string; revision:string; expires:number; lock:string };
export type AppendMode = 'ask'|'session'|'auto';
export type Confirmation = 'user'|'session_granted'|'session'|'automatic';
export type Outcome = {outcome:'saved';confirmation:Confirmation} |
  {outcome:'changed'|'busy'|'rejected'|'expired'|'unsupported'|'policy_changed'|'not_applied'|'unknown'};
export type Receive = (r:Request, valid:()=>Promise<boolean>, signal:AbortSignal, waiting:()=>Promise<void>, prepareReceipt:(digest:string)=>Promise<void>)=>Promise<Outcome>;
