import { createHash, randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { createReadStream, type Stats } from 'node:fs';
import { mkdir, open, lstat, realpath, readdir, rename, statfs, unlink, utimes, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { check } from './vault';

const hash = (s:string) => createHash('sha256').update(s).digest('hex');
// MCP clients frequently omit COMPUTERNAME / HOSTNAME from the stdio environment.
const machine = hash(process.platform==='win32'?hostname().toUpperCase():hostname()).slice(0,16);
const MiB = 1048576;
const budget = 1024 * MiB;
const busy = 'Another editor or writer holds a lock. Finish sync, check open copies and reread.';

// Publish a unique claim BEFORE scanning. Two simultaneous contenders can both
// fail, but can't both win. Never steal by age or unlink a successor's claim.
export async function claim(dir:string, name:string, offerAppend=false) {
  const prefix = '.'+name+'.hn-';
  let editor:string|undefined;
  const token = prefix+machine+'-'+process.pid+'-'+randomUUID()+'.lock';
  const file = path.join(dir,token);
  const handle = await open(file,'wx',0o600);
  await handle.close();
  const release = () => unlink(file);
  try {
    for (const other of await readdir(dir)) {
      if (other === token) continue;
      check(other !== '.'+name+'.lock',busy,'WRITE_LOCKED');
      if (!other.toLowerCase().startsWith(prefix.toLowerCase())) continue;
      const match = /^([a-f0-9]{16})-(\d+)-[a-f0-9-]{36}\.(open|lock)$/.exec(other.slice(prefix.length));
      if (!match) continue;
      check(match[1] === machine,busy,'WRITE_LOCKED');
      let alive=true;
      try { process.kill(Number(match[2]),0); }
      catch (e) { check((e as NodeJS.ErrnoException).code === 'ESRCH',busy,'WRITE_LOCKED'); alive=false; }
      if (alive) {
        check(offerAppend || match[3]!=='open','Operation unsupported while open. Save and close the note first.','LIVE_UNSUPPORTED');
        check(offerAppend && match[3]==='open' && !editor,busy,'WRITE_LOCKED');
        editor=other.slice(-41,-5);
        continue;
      }
      const stale = path.join(dir,other);
      const marker = await lstat(stale).catch(ignoreMissing);
      if (!marker) continue;
      check(marker.isFile() && marker.nlink===1 && !marker.size,busy,'WRITE_LOCKED');
      if (match[3]==='lock') await unlink(stale+'.tmp').catch(ignoreMissing);
      await unlink(stale).catch(ignoreMissing);
    }
    return {tmp:file+'.tmp',release,editor,token};
  } catch (e) { await release(); throw e; }
}
function ignoreMissing(e:NodeJS.ErrnoException) { if (e.code !== 'ENOENT') throw e; }

export async function space(dir:string, bytes:number) {
  const s = await statfs(dir);
  check(s.bavail*s.bsize >= bytes+8*MiB,'Insufficient free disk space for safe write and recovery. Free space and retry.');
}

function location() {
  const base=process.env.HANDNOTE_BACKUP_DIR || process.env.LOCALAPPDATA || process.env.XDG_STATE_HOME || path.join(homedir(),'.local','state');
  check(path.isAbsolute(base),'Use an absolute backup directory outside the vault.');
  return path.join(base,'HandNote','mcp-backups-v1');
}

function key(file:string) {
  return hash(process.platform==='win32' ? file.toLowerCase() : file);
}

async function entries(dir:string) {
  const rows=[];
  for (const name of await readdir(dir)) {
    const m=/^([a-f0-9]{64})-([a-f0-9]{64})\.bak$/.exec(name);
    if (!m) continue;
    const file=path.join(dir,name), stat=await lstat(file);
    if (stat.isFile() && stat.nlink===1) rows.push({file,id:m[1],digest:m[2],bytes:stat.size,time:stat.mtimeMs});
  }
  return rows.sort((a,b)=>b.time-a.time);
}

export async function report(file:string) {
  const dir=location();
  const rows=await entries(dir).catch(e=>{ignoreMissing(e);return [];});
  return {dir,totalBytes:rows.reduce((n,b)=>n+b.bytes,0),versions:rows.filter(b=>b.id===key(file))};
}

async function verify(row:{file:string;digest:string}) {
  const sha=createHash('sha256');
  for await (const block of createReadStream(row.file)) sha.update(block);
  check(sha.digest('hex')===row.digest,'Damaged backup. Inspect local backups before writing.');
}

// The local quota is shared across notes. Keep at least one complete copy of
// each, even if that means rejecting a new write. Never prune vault-side .bak.
export async function checkpoint(root:string, dest:string, source:FileHandle, initial:Stats, packed?:FileHandle) {
  const dir=location(), id=key(dest);
  const uid=process.getuid?.();
  const outside=(d:string)=>{const rel=path.relative(root,d);return path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep);};
  check(outside(dir),'Configure backups outside the vault.');
  await mkdir(dir,{recursive:true,mode:0o700});
  const real=await realpath(dir), info=await lstat(dir);
  check(outside(real) && !path.relative(real,dir) && info.isDirectory() &&
    (uid===undefined || (info.uid===uid && !(info.mode&0o077))),
    'Use a private, non-linked local backup directory outside the vault.');
  const lock=await claim(dir,'quota');
  try {
    const size=initial.size;
    const stable=async()=>{
      const now=await source.stat();
      check(now.size===size && now.ctimeMs===initial.ctimeMs && now.mtimeMs===initial.mtimeMs && now.nlink===1,
        'Source changed during backup. Finish syncing and read the note again.');
    };
    const rows=await entries(dir);
    const sha=createHash('sha256');
    const block=Buffer.allocUnsafe(MiB);
    for (let pos=0;pos<size;) {
      const {bytesRead:n}=await source.read(block,0,Math.min(block.length,size-pos),pos);
      check(n,'Source truncated while preparing backup.');
      sha.update(block.subarray(0,n));
      if (packed) await packed.writeFile(block.subarray(0,n));
      pos+=n;
    }
    await stable();
    const digest=sha.digest('hex'), file=path.join(dir,id+'-'+digest+'.bak');
    const duplicate=rows.find(row=>row.file===file);
    let used=rows.reduce((n,b)=>n+b.bytes,0);
    const counts=new Map<string,number>();
    const removable=rows.filter(row=>{
      const count=(counts.get(row.id)??0)+1;
      counts.set(row.id,count);
      return count>1 && row!==duplicate;
    }).reverse();
    for (const row of removable) {
      if (used+(duplicate?0:size)<=budget && row.time>Date.now()-7*86400000) break;
      await verify(row);
      await unlink(row.file);
      used-=row.bytes;
    }
    if (duplicate) {
      await verify(duplicate);
      await utimes(file,new Date(),new Date());
    } else {
      check(used+size<=budget,'Local backup budget (1 GiB) exhausted. Archive older copies manually or create a separate note.');
      await space(dir,size);
      const out=await open(lock.tmp,'wx',0o600);
      try {
        const written=createHash('sha256');
        for (let pos=0;pos<size;) {
          const {bytesRead:n}=await source.read(block,0,Math.min(block.length,size-pos),pos);
          check(n,'Source truncated during backup.');
          written.update(block.subarray(0,n));
          await out.writeFile(block.subarray(0,n));
          pos+=n;
        }
        check(written.digest('hex')===digest,'Source changed during backup.');
        await out.sync();
      } finally {await out.close();}
      await stable();
      await rename(lock.tmp,file);
    }
    await stable();
    const keep=size>=128*MiB ? 1 : 3;
    const older=(await entries(dir)).filter(r=>r.id===id && r.file!==file);
    for (const old of older.slice(keep-1)) { await verify(old); await unlink(old.file); }
    return path.basename(file);
  } finally {
    await unlink(lock.tmp).catch(ignoreMissing).finally(lock.release);
  }
}
