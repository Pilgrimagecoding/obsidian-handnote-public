import { localMac, lifetime, localFolder, requestLimit, type Request, type Receive } from './local-append';

// A narrow desktop-only surface. The mobile project intentionally has no Node globals.
type Stat = { isDirectory():boolean; isFile():boolean; uid:number; mode:number; dev:number;
  ino:number; nlink:number; size:number; ctimeMs:number; mtimeMs:number };
export type DesktopFS = {
  constants:{O_RDONLY:number;O_NOFOLLOW?:number};
  watch(path:string,options:{persistent:false},onChange:(event:string,file:string|null)=>void):
    {on(event:'error',listener:()=>void):void;close():void};
  promises:{
    lstat(path:string):Promise<Stat>;
    realpath(path:string):Promise<string>;
    mkdir(path:string,options:{recursive?:boolean;mode:number}):Promise<unknown>;
    readdir(path:string):Promise<string[]>;
    writeFile(path:string,data:string|Uint8Array,options:{flag:'wx';mode:number}):Promise<void>;
    open(path:string,flags:number):Promise<{stat():Promise<Stat>;close():Promise<void>;
      read(data:Uint8Array,offset:number,size:number,start:number):Promise<{bytesRead:number}>}>;
    unlink(path:string):Promise<void>;
    rename(from:string,to:string):Promise<void>;
    rmdir(path:string):Promise<void>;
  };
};

// Only for open desktop views. Markers in a synced vault alone cannot trigger
// an action. The private local inbox is single-slot and bound to this editor and the live writer lock.
export async function editorInbox(fs:DesktopFS, proc:{env:Record<string,string>;kill(pid:number,signal:number):void}, vault:string, dir:string, prefix:string,
  machine:string, session:string, receive:Receive) {
  const io=fs.promises;
  const root=localFolder(proc.env);
  if(!root || !vault || !fs.watch) return;
  const norm=(s:string)=>s.replaceAll('\\','/').replace(/\/$/,'').toLowerCase()+'/';
  const path=root+'/'+session;
  if(norm(path).startsWith(norm(vault))) return;
  await io.mkdir(root,{recursive:true,mode:0o700});
  const real=norm(await io.realpath(root));
  if(real.startsWith(norm(await io.realpath(vault))) || real!==norm(root)) return;
  const owner=(proc as {getuid?:()=>number}).getuid?.();
  const rootInfo=await io.lstat(root);
  if(!rootInfo.isDirectory() || (owner!==undefined && (rootInfo.uid!==owner || rootInfo.mode&0o077))) return;
  await io.mkdir(path,{mode:0o700});
  const key=crypto.getRandomValues(new Uint8Array(32));
  const secret=path+'/key';
  try { await io.writeFile(secret,key,{flag:'wx',mode:0o600}); }
  catch { await io.rmdir(path).catch(()=>{}); return; }
  const request=path+'/request', tmp=path+'/answering', answer=path+'/reply';
  const proof=path+'/prepared';
  const stop=new AbortController();
  let active=false, pending=false, last='';
  async function handle() {
    if(stop.signal.aborted) return;
    if(active){pending=true;return;}
    active=true;
    try {
      const stat=await io.lstat(request);
      if(!stat.isFile()||stat.nlink!==1||stat.size>requestLimit) return;
      const fd=await io.open(request,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
      let body:string;
      try {
        const st=await fd.stat();
        if(st.ino!==stat.ino || st.dev!==stat.dev || st.size!==stat.size || (owner!==undefined && st.uid!==owner)) return;
        const data=new Uint8Array(st.size);
        if((await fd.read(data,0,data.length,0)).bytesRead!==data.length) return;
        body=new TextDecoder('utf-8',{fatal:true}).decode(data);
      } finally { await fd.close(); }
      if(body.slice(0,64)!==await localMac(key,body.slice(64))) return;
      const r=JSON.parse(body.slice(64)) as Request;
      if (!r || typeof r.id!=='string' || !/^[a-f0-9-]{36}$/.test(r.id) || last===r.id ||
        !Number.isSafeInteger(r.expires) || r.expires>Date.now()+lifetime ||
        (r.started!==undefined && (!Number.isSafeInteger(r.started) || r.started>r.expires-lifetime)) ||
        typeof r.lock!=='string' || !r.lock.startsWith(prefix+machine+'-') || !r.lock.endsWith('-'+r.id+'.lock') ||
        !/^\d+-[a-f0-9-]{36}\.lock$/.test(r.lock.slice((prefix+machine+'-').length))) return;
      const pid=Number(r.lock.slice((prefix+machine+'-').length).split('-')[0]);
      const target=dir+prefix.slice(1,-4);
      const initial=await io.lstat(target);
      const claim=await io.lstat(dir+r.lock);
      if(!claim.isFile() || claim.nlink!==1 || claim.size || (owner!==undefined && claim.uid!==owner)) return;
      if(!initial.isFile() || initial.nlink!==1 || norm(await io.realpath(target))!==norm(target)) return;
      const owned=async()=>{
        if(!Number.isSafeInteger(pid)||pid<=0) return false;
        try { proc.kill(pid,0); } catch { return false; }
        const [file,lock]=await Promise.all([io.lstat(request),io.lstat(dir+r.lock)]);
        return !stop.signal.aborted && file.isFile() && file.nlink===1 && file.ino===stat.ino && file.dev===stat.dev &&
          file.size===stat.size && file.ctimeMs===stat.ctimeMs && file.mtimeMs===stat.mtimeMs &&
          lock.isFile() && lock.nlink===1 && !lock.size && lock.dev===claim.dev &&
          lock.ino===claim.ino && lock.ctimeMs===claim.ctimeMs;
      };
      const valid=async()=>{
        const now=await io.lstat(target);
        return now.isFile() && now.nlink===1 && now.dev===initial.dev && now.ino===initial.ino &&
          now.ctimeMs===initial.ctimeMs && now.mtimeMs===initial.mtimeMs && now.size===initial.size &&
          norm(await io.realpath(target))===norm(target) && await owned() && Date.now()<r.expires;
      };
      const discard=async()=>{
        const current=await io.lstat(request).catch(()=>null);
        if(current?.ino===stat.ino && current.ctimeMs===stat.ctimeMs) await io.unlink(request).catch(()=>{});
      };
      if(!await valid().catch(()=>false)) return await discard();
      last=r.id;
      const withdrawn=new AbortController();
      // Only poll during a request, so a terminated writer
      // cannot leave an actionable prompt in a different foreground tab.
      const poll=window.setInterval(()=>void owned().catch(()=>false).then(ok=>{
        if(!ok) withdrawn.abort();
      }),500);
      const reply=async(result:object,destination=answer)=>{
        const payload=JSON.stringify({id:r.id,...result});
        await io.writeFile(tmp,await localMac(key,payload)+payload,{flag:'wx',mode:0o600});
        try { await io.rename(tmp,destination); } finally { await io.unlink(tmp).catch(()=>{}); }
      };
      const waiting=async()=>{if(await valid()) await reply({outcome:'waiting'});};
      // Keep the signed intent separate from the replaceable status. It is
      // never evidence of a save without an exact match on independent reread.
      const prepareReceipt=(digest:string)=>reply({outcome:'prepared',digest},proof);
      const result=await receive(r,valid,AbortSignal.any([withdrawn.signal,stop.signal]),waiting,prepareReceipt)
        .catch(()=>({outcome:'unknown'})).finally(()=>window.clearInterval(poll));
      if(stop.signal.aborted) return;
      // A timeout can be acknowledged after the write deadline, never applied.
      if(!await owned().catch(()=>false)) return await discard();
      await reply(result);
    } catch { /* A partial, withdrawn or untrusted request is never authorized. */ }
    finally {
      active=false;
      if(pending){pending=false;void handle();}
    }
  }
  let watcher;
  try {
    watcher=fs.watch(path,{persistent:false},(_event:string,file:string|null)=>{
      if(!file || file==='request') void handle();
    });
  } catch { await io.unlink(secret).catch(()=>{});await io.rmdir(path).catch(()=>{});return; }
  watcher.on('error',()=>{stop.abort();watcher.close();});
  void handle();
  return async()=>{
    stop.abort();
    watcher.close();
    for (const file of [secret,request,tmp,answer,proof,path+'/sending']) await io.unlink(file).catch(()=>{});
    await io.rmdir(path).catch(()=>{});
  };
}
