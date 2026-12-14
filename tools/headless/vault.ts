import { constants } from 'node:fs';
import { open, link, rename, unlink, lstat, realpath, opendir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Append } from '../../src/storage/local-append';
import { askEditor } from './live';
import { claim, checkpoint, report, space } from './safety';
import { createHash } from 'node:crypto';
import { crc32, descriptor, directory, localHeader, type StoredEntry } from '../../src/storage/zip-store';

export class NoteError extends Error {
  constructor(message:string, readonly code?:string) { super(message); }
}
export function check(value: unknown, message: string, code?:string): asserts value {
  if (!value) throw new NoteError(message,code);
}

export function message(error: unknown) {
  if (error instanceof NoteError) return error.message;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (/CLOUD_FILE|0x8007016a|0x800701aa|0x80070185|cloud file provider|云文件提供程序/i.test(String(code)+' '+String(error)) ||
      ['EIO','ENODATA','UNKNOWN','ENETDOWN','ENETUNREACH','ETIMEDOUT'].includes(code ?? ''))
    return 'File offline or unavailable. Check the cloud provider and download just this file locally, then retry.';
  if (code==='EACCES'||code==='EPERM') return 'Access denied. Check folder and file permissions for this account.';
  if (code==='ENOENT'||code==='ENOTDIR') return 'Path missing. Verify --vault and the relative note path, then check local sync.';
  if (code==='ENOSPC') return 'Not enough disk space. Free space before retrying.';
  return 'Operation failed. Check the path, permissions and file integrity.';
}

const MAX_JSON = 32 * 1024 * 1024;

async function range(file: FileHandle, start: number, length: number) {
  check(start >= 0 && length <= MAX_JSON, 'Note record exceeds 32 MiB.');
  const data = Buffer.alloc(length);
  let n = 0;
  while (n < length) {
    const { bytesRead } = await file.read(data, n, length - n, start + n);
    check(bytesRead, 'Incomplete note or package.');
    n += bytesRead;
  }
  return data;
}

// The writer appends a complete STORE directory at each checkpoint. Only read the
// final committed directory. A truncated tail must be recovered in HandNote first.
async function record(file: FileHandle, size: number, target = 'handnote.json') {
  const entries: StoredEntry[] = [];
  if (size < 4 || (await range(file, 0, 4)).readUInt32LE() !== 0x04034b50) {
    check(target === 'handnote.json', 'Missing document package.');
    return { bytes: await range(file, 0, size), packed: false, entries };
  }
  const invalid = 'Damaged or unsupported package. Open it in HandNote to recover.';
  check(size >= 22 && size <= 0xffffffff, invalid);
  const end = await range(file, size - 22, 22);
  const count = end.readUInt16LE(10), length = end.readUInt32LE(12), offset = end.readUInt32LE(16);
  check(end.readUInt32LE() === 0x06054b50 && !end.readUInt32LE(4) && !end.readUInt16LE(20) &&
    count === end.readUInt16LE(8) && count <= 10000 && length <= 4000000 && offset + length === size - 22, invalid);
  const directory = await range(file, offset, length);
  const names = new Set<string>();
  let cursor = 0;
  let bytes: Buffer | undefined, span:{start:number;length:number}|undefined;
  for (let i = 0; i < count; i++) {
    const row = directory.subarray(cursor);
    check(row.length >= 46 && row.readUInt32LE() === 0x02014b50, invalid);
    const nameLength = row.readUInt16LE(28);
    cursor += 46 + nameLength + row.readUInt16LE(30) + row.readUInt16LE(32);
    check(cursor <= length, invalid);
    const name = new TextDecoder('utf-8',{fatal:true}).decode(row.subarray(46,46+nameLength));
    check(name && !names.has(name) && !row.readUInt16LE(10) && !(row.readUInt16LE(8)&1) &&
      row.readUInt32LE(20) === row.readUInt32LE(24) && row.readUInt32LE(42)+30+nameLength+row.readUInt32LE(24)<=offset,invalid);
    names.add(name);
    entries.push({name, size:row.readUInt32LE(24), offset:row.readUInt32LE(42), crc:row.readUInt32LE(16)});
    if (name !== target) continue;
    const pos = row.readUInt32LE(42), n = row.readUInt32LE(24);
    const header = await range(file, pos, 30 + nameLength);
    check(header.readUInt32LE() === 0x04034b50 && !header.readUInt16LE(8) && header.readUInt16LE(26) === nameLength &&
      header.toString('utf8', 30) === target, invalid);
    const start = pos + header.length + header.readUInt16LE(28);
    check(start + n <= offset, invalid);
    if (target!=='handnote.json') {
      span={start,length:n};
      bytes=Buffer.alloc(0);
      continue;
    }
    bytes = await range(file, start, n);
    check(crc32(bytes) === row.readUInt32LE(16), invalid);
  }
  check(cursor === length && bytes, invalid);
  return { bytes, packed: true, entries, span };
}

function segments(relative: string) {
  const parts = relative.replaceAll('\\', '/').split('/');
  check(relative.length <= 1024 && parts.length <= 64 &&
    parts.every(part => part && !part.startsWith('.') && !/[:*?"<>|\x00-\x1f]|[. ]$/.test(part) &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)), 'Expected a visible relative vault path.');
  return parts;
}

export class Vault {
  private constructor(private root: string) {}
  static async at(root: string) {
    check(root, 'Specify a vault directory.');
    const canonical = await realpath(root).catch(e=>{throw new NoteError('Invalid --vault directory. '+message(e));});
    check((await lstat(canonical)).isDirectory(), 'Vault must be a directory.');
    return new Vault(canonical);
  }
  private async resolve(relative: string, directory = false, extension = '.handnote') {
    const parts = segments(relative);
    let current = this.root;
    for (const part of parts) {
      current = path.join(current, part);
      const stat = await lstat(current);
      check(!stat.isSymbolicLink(), 'Links are outside this reader’s scope.');
    }
    const real = await realpath(current);
    const rel = path.relative(this.root, real);
    check(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.split(path.sep).some(p => p.startsWith('.')), 'Outside vault.');
    const stat = await lstat(real);
    check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1 && real.toLowerCase().endsWith(extension),
      'Expected a regular .handnote file or directory.');
    return { real, stat };
  }

  async backups(note:string) {
    check(/\.handnote$/i.test(note),'Specify --note with a relative .handnote path.');
    const parts=segments(note), name=parts.pop()!;
    const dir=parts.length ? (await this.resolve(parts.join('/'),true)).real : this.root;
    return report(path.join(dir,name));
  }

  private verified = new Set<string>();
  async pdf(note:string, size:number, expected:string, entry?:string, signal?:AbortSignal) {
    const ext=entry?'.handnote':'.pdf';
    check(size>0 && size<=0x7fffffff && entry!=='handnote.json','Unsupported PDF asset.');
    const {real,stat}=await this.resolve(note,false,ext);
    const file=await open(real,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    const same=(f:typeof stat)=>f.isFile() && f.nlink===1 && f.ino===stat.ino && f.dev===stat.dev &&
      f.size===stat.size && f.mtimeMs===stat.mtimeMs && f.ctimeMs===stat.ctimeMs;
    const changed='PDF changed. Check the original and re-import if necessary.';
    try {
      check(same(await file.stat()),changed);
      const span=entry ? (await record(file,stat.size,entry)).span : {start:0,length:stat.size};
      check(span && size===span.length,changed);
      const key=JSON.stringify([real,stat.dev,stat.ino,stat.ctimeMs,stat.mtimeMs,stat.size,span.start,size,expected]);
      // Integrity check once per immutable local snapshot. Only request ranges
      // for rendering; never hand the browser a path or a full source buffer.
      if (!this.verified.has(key)) {
        const hash=createHash('sha256'), buf=Buffer.allocUnsafe(1048576);
        for (let i=0;i<size;) {
          signal?.throwIfAborted();
          const {bytesRead:n}=await file.read(buf,0,Math.min(size-i,buf.length),span.start+i);
          check(n,changed);
          hash.update(buf.subarray(0,n));
          i+=n;
        }
        check(hash.digest('hex')===expected && same(await file.stat()),changed);
        if (this.verified.size>=16) this.verified.clear();
        this.verified.add(key);
      }
      let transferred=0;
      return {
        size,
        get transferred(){return transferred;},
        read:(from:number,to:number)=>{
          check(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from>=0 && to>from &&
            to<=size && to-from<=1048576 && (transferred+=to-from)<=128*1048576,'PDF range budget exceeded.');
          return range(file,span.start+from,to-from);
        },
        close:async()=>{
          try {check(same(await file.stat()) && same(await lstat(real)),changed);}
          finally {await file.close();}
        }
      };
    } catch(e) {await file.close();throw e;}
  }

  async read(note: string, ext: '.handnote'|'.md' = '.handnote') {
    check(note.toLowerCase().endsWith(ext), 'Unexpected file extension.');
    const { real, stat } = await this.resolve(note, false, ext);
    const file = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const before = await file.stat();
      check(before.isFile() && before.dev === stat.dev && before.ino === stat.ino && before.nlink === 1, 'File changed. Retry.');
      if (ext === '.md') check(before.size <= 1048576, 'Markdown exceeds 1 MiB.');
      const result = ext === '.handnote' ? await record(file, before.size) :
        {bytes:await range(file,0,before.size), packed:false, entries:[]};
      const after = await file.stat();
      check(before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'File changed. Retry.');
      const hash = createHash('sha256').update(result.bytes);
      if (result.packed) hash.update(JSON.stringify(result.entries));
      return {...result, stat:before, revision:hash.digest('hex')};
    } finally {
      await file.close();
    }
  }

  // Cooperating writers share an exclusive lock. Never truncate a note, even on failure.
  async commit(note: string, bytes: Buffer, revision?: string, checkSource?: () => Promise<void>, append?:Append, signal?:AbortSignal, waiting?:()=>void) {
    check(bytes.length <= MAX_JSON && /\.handnote$/i.test(note), 'Expected a .handnote file up to 32 MiB.');
    const parts = segments(note), name = parts.pop()!;
    const parent = async () => parts.length ? (await this.resolve(parts.join('/'),true)).real : this.root;
    const dir = await parent(), dest = path.join(dir,name);
    signal?.throwIfAborted();
    const {tmp,release,editor,token}=await claim(dir,name,!!append && !!revision);
    let backup:string|undefined;
    let madeTemp = false;
    const conflict = 'File changed. Finish syncing and read the note again.';
    try {
      const before = revision ? await this.read(note) : undefined;
      check(!before || before.revision === revision,conflict,'REVISION_CHANGED');
      if(before?.packed) {
        const overhead=before.stat.size-before.entries.reduce((sum,e)=>sum+e.size,0);
        check(overhead+bytes.length<=64*1024*1024,'Package history limit reached. Keep this file intact and continue in a separate note.','PACKAGE_LIMIT');
      }
      if (before) check(before.stat.size <= 512*1024*1024, 'Write limit is 512 MiB. Create a separate note.');
      const preserve=async (snapshot:NonNullable<typeof before>,output?:FileHandle)=>{
        const source=await open(dest,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
        try {
          const stat=await source.stat();
          check(stat.ino===snapshot.stat.ino && stat.dev===snapshot.stat.dev && stat.nlink===1 &&
            stat.ctimeMs===snapshot.stat.ctimeMs && stat.size===snapshot.stat.size && stat.mtimeMs===snapshot.stat.mtimeMs,conflict,'REVISION_CHANGED');
          backup=await checkpoint(this.root,dest,source,stat,snapshot.packed?output:undefined);
        } finally { await source.close(); }
      };
      if (editor && before && append && revision) {
        check(before.packed===append.packed,'Package changed. Reread the note.','REVISION_CHANGED');
        check(!before.packed || bytes.length<=16*1024*1024-65536,
          'Checkpoint too large for an open package. Save, close and reread.','LIVE_UNSUPPORTED');
        await space(dir,bytes.length+4000000);
        await preserve(before);
        await checkSource?.();
        check(await parent()===dir && (await this.read(note)).revision===revision,conflict,'REVISION_CHANGED');
        const receipt=await askEditor(this.root,editor,token,revision,append,signal,waiting,
          append.markdown ? async()=>{await checkSource?.();return (await this.read(note)).revision;} : undefined);
        return {backup,receipt};
      }
      await space(dir,bytes.length+(before?.packed?before.stat.size:0));
      const output = await open(tmp,'wx+',0o600);
      madeTemp = true;
      try {
        if(before) await preserve(before,output);
        if (before?.packed) {
          const entry = {name:'handnote.json',size:bytes.length,crc:crc32(bytes),offset:before.stat.size};
          await output.writeFile(localHeader(entry.name));
          await output.writeFile(bytes);
          await output.writeFile(descriptor(entry));
          const entries = before.entries.map(e => e.name === entry.name ? entry : e);
          await output.writeFile(directory(entries,(await output.stat()).size));
        } else await output.writeFile(bytes);
        await output.sync();
        check((await record(output,(await output.stat()).size)).bytes.equals(bytes), 'Temporary write failed validation.');
      } finally { await output.close(); }
      check(await parent() === dir,conflict,'REVISION_CHANGED');
      await checkSource?.();
      if (before) {
        const now = await this.read(note);
        check(now.revision === revision && now.stat.ino === before.stat.ino && now.stat.dev === before.stat.dev &&
          now.stat.size === before.stat.size && now.stat.ctimeMs === before.stat.ctimeMs && now.stat.mtimeMs === before.stat.mtimeMs,conflict,'REVISION_CHANGED');
        signal?.throwIfAborted();
        await rename(tmp,dest);
      } else {
        signal?.throwIfAborted();
        await link(tmp,dest).catch(() => {throw new NoteError('Cannot create note. Use an unused name on a filesystem supporting hard links.');});
        await unlink(tmp);
      }
      madeTemp = false;
      check((await this.read(note)).bytes.equals(bytes), 'Post-write check failed. Inspect sync state and backup before retrying.');
      return {backup,receipt:undefined};
    } finally {
      try { if (madeTemp) await unlink(tmp); } finally { await release(); }
    }
  }

  async list(folder: string, since: number, offset: number, limit: number, signal?:AbortSignal) {
    const start = folder ? (await this.resolve(folder, true)).real : this.root;
    const pending = [start];
    const notes = [];
    let visited = 0;
    while (pending.length) {
      const current = pending.pop()!;
      for await (const entry of await opendir(current)) {
        signal?.throwIfAborted();
        check(++visited <= 50000, 'Directory too large. Choose a smaller folder.');
        if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
        const relative = path.relative(this.root, path.join(current, entry.name)).split(path.sep).join('/');
        if (entry.isDirectory()) pending.push((await this.resolve(relative, true)).real);
        if (!entry.isFile() || !/\.handnote$/i.test(entry.name)) continue;
        const stat = await lstat(path.join(current, entry.name));
        if (stat.nlink !== 1 || stat.mtimeMs < since) continue;
        notes.push({ path: relative, modified: Math.trunc(stat.mtimeMs), bytes: stat.size });
      }
    }
    notes.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return { total: notes.length, notes: notes.slice(offset, offset + limit), next: offset + limit < notes.length ? offset + limit : null };
  }
}
