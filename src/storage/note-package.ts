import { Platform, type App, type DataAdapter, type TFile } from 'obsidian';
type RangeReader = {open(path:string,mode:'r'):Promise<{
  read(data:Uint8Array,offset:number,length:number,position:number):Promise<{bytesRead:number}>;
  close():Promise<void>;
}>};
declare function require(name:'fs'):{promises?:RangeReader}|undefined;
import type { HandNoteDocument, DocSource } from '../document/model';
import { crc32, crcUpdate, descriptor, directory, localHeader, type StoredEntry } from './zip-store';
import { shaText } from './local-append';
import { SaveRace } from './sync-guard';

// appendBinary is public from 1.12.3. Check the actual adapter before converting
// a plain note or starting a checkpoint, including on older mobile runtimes.
function binaryWriter(adapter:{appendBinary?(path:string,data:ArrayBuffer):Promise<void>}) {
  if(typeof adapter.appendBinary!=='function') throw new Error('This adapter cannot append binary data. Update Obsidian to 1.12.3 or later.');
  return adapter.appendBinary.bind(adapter);
}

const NOTE = 'handnote.json';
const CHUNK = 4 * 1024 * 1024;
const MAX_NOTE_BYTES = 128e6;
const BACKGROUND_READ_LIMIT = 16 * 1024 * 1024;
class BackgroundReadLimit extends Error {}

// Only an exact byte match can explain a changed timestamp. Never re-read an
// unbounded PDF through a mobile bridge, or retain source chunks on autosave.
const IMPORT_VERIFY_LIMIT = 16 * 1024 * 1024;
export class PackageChange extends Error {
  constructor(readonly reason: 'missing' | 'size' | 'content' | 'stamp', detail: string) {
    super(`Package changed during append (${reason}): ${detail}`);
  }
}
class NoteSizeLimit extends Error {
  constructor() { super('The handwriting record exceeds the 128 MB package limit.'); }
}
const decoder = new TextDecoder('utf-8', { fatal: true });
interface Index { entries: StoredEntry[]; text: string; size: number; mtime: number; packed: boolean }
const stores = new WeakMap<App, NotePackages>();
export function notePackages(app: App): NotePackages {
  let store = stores.get(app); if (!store) { store = new NotePackages(app); stores.set(app, store); } return store;
}
export function bindPackageSources(doc: HandNoteDocument, path: string): void {
  for (const source of Object.values(doc.sources ?? {})) if (source.containerId === doc.id && source.entry) source.path = path;
}

/** Desktop uses native range reads; mobile uses its resource URL, falling back to a Blob.
 * The Blob is scoped to one read, never a retained base64 copy of a large PDF. */
class Reader {
  private blob: Blob | null = null;
  constructor(private adapter: DataAdapter, private path: string, readonly size: number, private readonly rangeOnly = false) {}
  plainText(): Promise<string> {
    return this.blob ? this.blob.text() : this.adapter.read(this.path);
  }
  async range(start: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    if (start < 0 || length < 0 || start + length > this.size) throw new Error('Invalid package byte range');
    const desktop = this.adapter as DataAdapter & { getFullPath?: (path: string) => string };
    // Mobile adapters also expose getFullPath and a require shim. Neither implies Node.js.
    // Only probe native modules on desktop, and tolerate unavailable module shims there.
    let fs:RangeReader|undefined;
    if (Platform.isDesktopApp && typeof desktop.getFullPath === 'function' && typeof require === 'function') {
      try { fs = require('fs')?.promises; } catch { /* use the adapter/resource reader */ }
    }
    if (typeof fs?.open === 'function') {
      const file = await fs.open(desktop.getFullPath!(this.path), 'r');
      try { const bytes = new Uint8Array(length); let at = 0;
        while (at < length) { const r = await file.read(bytes, at, length - at, start + at); if (!r.bytesRead) throw new Error('Incomplete package'); at += r.bytesRead; }
        return bytes;
      } finally { await file.close(); }
    }
    if (this.blob) return new Uint8Array(await this.blob.slice(start, start + length).arrayBuffer());
    try {
      const response = await fetch(this.adapter.getResourcePath(this.path), { headers: { Range: `bytes=${start}-${start + length - 1}` }, cache: 'no-store' });
      if (response.status === 206) {
        const range = response.headers.get('content-range');
        if (range?.startsWith(`bytes ${start}-${start + length - 1}/`)) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length === length) return bytes;
        }
        void response.body?.cancel().catch(() => undefined);
        throw new Error('Incorrect resource range');
      }
      if (this.rangeOnly) {
        void response.body?.cancel().catch(() => undefined);
        throw new BackgroundReadLimit();
      }
      if (!response.ok) throw new Error('Resource unavailable');
      this.blob = await response.blob();
      if (this.blob.size !== this.size) { this.blob = null; throw new Error('Resource changed'); }
    } catch {
      if (this.rangeOnly) throw new BackgroundReadLimit();
      this.blob = new Blob([await this.adapter.readBinary(this.path)]);
      if (this.blob.size !== this.size) throw new Error('Package changed during read');
    }
    return new Uint8Array(await this.blob.slice(start, start + length).arrayBuffer());
  }
}

/** Every mutation of one package is serialized. The last complete ZIP directory is its commit.
 * Old source bytes are never rewritten by autosave; only the small handnote.json is appended. */
export class NotePackages {
  private cache = new Map<string, Index>();
  private queues = new Map<string, Promise<unknown>>();
  private readonly plainWrites = new Map<string, { changes: number }>();
  private remember(path: string, value: Index): void {
    this.cache.delete(path); this.cache.set(path, value);
    let chars = [...this.cache.values()].reduce((n, v) => n + v.text.length, 0);
    while (this.cache.size > 8 || (chars > 16 * 1024 * 1024 && this.cache.size > 1)) {
      const key = this.cache.keys().next().value as string;
      chars -= this.cache.get(key)?.text.length ?? 0; this.cache.delete(key);
    }
  }
  constructor(private app: App) {}
  invalidate(path: string): void {
    const write = this.plainWrites.get(path);
    if (write) write.changes++;
    this.cache.delete(path);
  }
  private async locked<T>(path: string, task: () => Promise<T>): Promise<T> {
    const old = this.queues.get(path) ?? Promise.resolve();
    const next = old.catch(() => undefined).then(task); this.queues.set(path, next);
    try { return await next; } finally { if (this.queues.get(path) === next) this.queues.delete(path); }
  }
  private async index(path: string, background = false): Promise<Index> {
    if (/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path)) throw new Error('Invalid vault path');
    const adapter = this.app.vault.adapter, stat = await adapter.stat(path);
    if (!stat || stat.type !== 'file') throw new Error('Note not found');
    const cached = this.cache.get(path);
    if (cached && cached.size === stat.size && cached.mtime === stat.mtime) {
      if (background && cached.text.length > BACKGROUND_READ_LIMIT) throw new BackgroundReadLimit();
      return cached;
    }
    const largeBackgroundRead = background && stat.size > BACKGROUND_READ_LIMIT;
    const reader = new Reader(adapter, path, stat.size, largeBackgroundRead);
    const head = await reader.range(0, Math.min(4, stat.size));
    if (head.length < 4 || new DataView(head.buffer).getUint32(0, true) !== 0x04034b50) {
      if (largeBackgroundRead) throw new BackgroundReadLimit();
      const value = { entries: [], text: await reader.plainText(), size: stat.size, mtime: stat.mtime, packed: false };
      this.remember(path, value); return value;
    }
    // Recover a complete earlier checkpoint after interrupted append (scan bounded chunks).
    for (let end = stat.size; end > 0;) {
      const start = Math.max(0, end - CHUNK), bytes = await reader.range(start, end - start);
      const v = new DataView(bytes.buffer);
      for (let i = bytes.length - 22; i >= 0; i--) {
        if (v.getUint32(i, true) !== 0x06054b50 || v.getUint16(i + 4, true) || v.getUint16(i + 6, true)) continue;
        const count = v.getUint16(i + 10, true), length = v.getUint32(i + 12, true), offset = v.getUint32(i + 16, true);
        if (count > 10000 || length > 4e6 || offset + length !== start + i) continue;
        try {
          const central = await reader.range(offset, length), cv = new DataView(central.buffer);
          const entries: StoredEntry[] = []; let at = 0;
          for (let n = 0; n < count; n++) {
            if (cv.getUint32(at, true) !== 0x02014b50 || cv.getUint16(at + 10, true) !== 0) throw new Error('Unsupported package compression');
            const nl = cv.getUint16(at + 28, true), extra = cv.getUint16(at + 30, true), comment = cv.getUint16(at + 32, true);
            const entry = { name: decoder.decode(central.subarray(at + 46, at + 46 + nl)), offset: cv.getUint32(at + 42, true), size: cv.getUint32(at + 24, true), crc: cv.getUint32(at + 16, true) };
            if (entry.offset + 30 + entry.size > offset || entry.size !== cv.getUint32(at + 20, true)) throw new Error('Invalid package entry');
            entries.push(entry); at += 46 + nl + extra + comment;
          }
          if (at !== length) continue;
          const note = entries.find(e => e.name === NOTE);
          if (!note) continue;
          if (background && note.size > BACKGROUND_READ_LIMIT) throw new BackgroundReadLimit();
          if (note.size > MAX_NOTE_BYTES) throw new NoteSizeLimit();
          const text = decoder.decode(await this.entryBytes(reader, note));
          const value = { entries, text, size: stat.size, mtime: stat.mtime, packed: true };
          this.remember(path, value); return value;
        } catch (error) {
          if (error instanceof BackgroundReadLimit || error instanceof NoteSizeLimit) throw error;
          // An interrupted newer directory: find the last intact checkpoint.
        }
      }
      if (!start) break;
      if (largeBackgroundRead) throw new BackgroundReadLimit();
      end = start + 21;
    }
    throw new Error('No intact HandNote package checkpoint');
  }
  private async entryBytes(reader: Reader, entry: StoredEntry): Promise<Uint8Array<ArrayBuffer>> {
    if (entry.size > 512 * 1024 * 1024) throw new Error('Embedded source exceeds 512 MiB');
    const head = await reader.range(entry.offset, 30), v = new DataView(head.buffer);
    if (v.getUint32(0, true) !== 0x04034b50) throw new Error('Invalid package entry header');
    const start = entry.offset + 30 + v.getUint16(26, true) + v.getUint16(28, true);
    const bytes = await reader.range(start, entry.size);
    let crc = 0xffffffff;
    for (let at = 0; at < bytes.length; at += CHUNK) { crc = crcUpdate(crc, bytes.subarray(at, at + CHUNK)); if (bytes.length > CHUNK) await new Promise(r => setTimeout(r, 0)); }
    if (((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw new Error('Package entry checksum mismatch');
    return bytes;
  }
  read(path: string): Promise<string> { return this.locked(path, async () => (await this.index(path)).text); }
  readForIndex(path: string): Promise<string | null> {
    return this.locked(path, async () => {
      try { return (await this.index(path, true)).text; } catch (error) {
        if (error instanceof BackgroundReadLimit) return null;
        throw error;
      }
    });
  }
  /** Only seed the cached text when the host delivered exactly our modify notification during
   * process(). Every later event, including an external write preserving mtime and size,
   * invalidates it normally. Adapters that cannot confirm our stamp take the fresh-read path. */
  writePlain(file: TFile, text: string, checkCurrent: (disk: string) => void): Promise<void> {
    const path = file.path;
    return this.locked(path, async () => {
      const seen = { changes: 0 }, mtime = Date.now();
      this.plainWrites.set(path, seen);
      try {
        await this.app.vault.process(file, disk => { checkCurrent(disk); return text; }, { mtime });
        if (seen.changes === 1 && file.path === path && file.stat.mtime === mtime) {
          this.remember(path, { entries: [], text, size: file.stat.size, mtime, packed: false });
        } else this.cache.delete(path);
      } finally { this.plainWrites.delete(path); }
    });
  }
  isPacked(path: string): Promise<boolean> { return this.locked(path, async () => (await this.index(path)).packed); }
  entry(path: string, name: string): Promise<ArrayBuffer> {
    return this.locked(path, async () => {
      const ix = await this.index(path), entry = ix.entries.find(e => e.name === name);
      if (!entry) throw new Error('Embedded source not found');
      return (await this.entryBytes(new Reader(this.app.vault.adapter, path, ix.size), entry)).buffer;
    });
  }
  async ensure(file: TFile, expected?: string): Promise<void> {
    await this.locked(file.path, async () => {
      const ix = await this.index(file.path);
      if (expected !== undefined && ix.text !== expected) throw new SaveRace();
      if (ix.packed) return;
      binaryWriter(this.app.vault.adapter);
      const bytes = new TextEncoder().encode(ix.text), entry = { name: NOTE, offset: 0, size: bytes.length, crc: crc32(bytes) };
      if (bytes.length > MAX_NOTE_BYTES) throw new NoteSizeLimit();
      const head = localHeader(NOTE), tail = directory([entry], head.length + bytes.length + 16);
      const blob = new Blob([head, bytes, descriptor(entry), tail]);
      const payload = await blob.arrayBuffer();
      if (await this.app.vault.adapter.read(file.path) !== ix.text) throw new SaveRace();
      // This conversion contains only the existing note, before any large source is appended.
      await this.app.vault.modifyBinary(file, payload); this.cache.delete(file.path);
    });
  }
  private async append(path: string, ix: Index, files: { name: string; blob: Blob }[], signal?: AbortSignal, noteText?: string, writing?: () => boolean, forImport = false): Promise<void> {
    const adapter = this.app.vault.adapter, entries = ix.entries.slice(); let offset = ix.size;
    const appendBytes=binaryWriter(adapter);
    let stamp = ix.mtime, writtenSize = ix.size;
    const waitForPen = async () => {
      while (writing?.()) await new Promise(resolve => setTimeout(resolve, 32));
    };
    const importing = files.some(file => file.name !== NOTE);
    let committed = false;
    let previousSize: number | undefined;
    let proof: Uint8Array[] | undefined;
    // A provider may expose the previous stat briefly after appendBinary returns.
    // Retry only the metadata read. Repeating appendBinary would duplicate data.
    const observe = async (expected: number, phase: string, previous?: number) => {
      let stat = await adapter.stat(path).catch(() => null);
      for (const delay of [25, 75, 150]) {
        if (stat && (stat.type !== 'file' || stat.size === expected || stat.size !== previous)) break;
        await new Promise(resolve => setTimeout(resolve, delay));
        stat = await adapter.stat(path).catch(() => null);
      }
      if (!stat || stat.type !== 'file') throw new PackageChange('missing', phase);
      if (stat.size !== expected) throw new PackageChange('size', `${phase}, expected ${expected}, got ${stat.size}`);
      return stat;
    };
    const check = async (phase: string) => {
      const stat = await observe(writtenSize, phase, previousSize);
      if (stat.mtime === stamp) return stat;
      if (!proof) throw new PackageChange('stamp', `${phase}, expected ${stamp}, got ${stat.mtime}`);
      const disk = await adapter.readBinary(path).catch(() => null);
      if (!disk) throw new PackageChange('missing', phase);
      const actual = new Uint8Array(disk);
      let at = 0;
      for (const part of proof) {
        for (let i = 0; i < part.length; i++) {
          if (actual[at++] !== part[i]) throw new PackageChange('content', phase);
        }
      }
      if (at !== actual.length || at !== writtenSize) throw new PackageChange('size', phase);
      const stable = await observe(writtenSize, phase);
      if (stable.mtime !== stat.mtime) throw new PackageChange('stamp', phase);
      stamp = stable.mtime;
      return stable;
    };
    const write = async (bytes: ArrayBuffer) => {
      await waitForPen();
      await check('before write');
      signal?.throwIfAborted();
      const expected = writtenSize + bytes.byteLength;
      await appendBytes(path, bytes);
      const after = await observe(expected, 'after write', writtenSize);
      if (expected > IMPORT_VERIFY_LIMIT) proof = undefined;
      else proof?.push(new Uint8Array(bytes));
      previousSize = writtenSize;
      writtenSize = after.size; stamp = after.mtime;
    };
    try {
      if ((importing || forImport) && ix.size <= IMPORT_VERIFY_LIMIT) {
        signal?.throwIfAborted();
        await check('before snapshot');
        const original = await adapter.readBinary(path).catch(() => null);
        if (original && original.byteLength !== ix.size) throw new PackageChange('size', 'before snapshot');
        // Don't accept bytes captured across a replacement as our own initial proof.
        if (original) {
          await check('after snapshot');
          proof = [new Uint8Array(original)];
        }
      }
      for (const file of files) {
        if (file.name !== NOTE && entries.some(e => e.name === file.name && e.size === file.blob.size)) continue;
        signal?.throwIfAborted();
        if (offset + file.blob.size + 4e6 > 0xffff0000) throw new Error('HandNote package exceeds the 4 GB ZIP limit');
        const head = localHeader(file.name), entry = { name: file.name, offset, size: file.blob.size, crc: 0 };
        await write(head.buffer); offset += head.length;
        let crc = 0xffffffff;
        for (let at = 0; at < file.blob.size; at += CHUNK) {
          signal?.throwIfAborted();
          const bytes = new Uint8Array(await file.blob.slice(at, at + CHUNK).arrayBuffer());
          // Mobile bridge calls and CRC work can otherwise occupy the next whole pen frame.
          for (let n = 0; n < bytes.length; n += 256 * 1024) {
            if (writing && n > 0) { await new Promise(r => setTimeout(r, 0)); await waitForPen(); }
            crc = crcUpdate(crc, bytes.subarray(n, n + 256 * 1024));
          }
          await write(bytes.buffer); offset += bytes.length;
          await new Promise(r => setTimeout(r, 0));
        }
        entry.crc = (crc ^ 0xffffffff) >>> 0;
        await write(descriptor(entry).buffer); offset += 16;
        const old = entries.findIndex(e => e.name === file.name); if (old >= 0) entries.splice(old, 1); entries.push(entry);
      }
      await write(directory(entries, offset).buffer);
      committed = true;
      const stat = await check('after commit');
      const note = files.find(f => f.name === NOTE);
      this.remember(path, { entries, text: noteText ?? (note ? await note.blob.text() : ix.text), size: stat.size, mtime: stat.mtime, packed: true });
    } catch (e) {
      // Re-publish the old complete directory after failed/cancelled append; old note and
      // originals stay intact. A crash before this still recovers the earlier directory.
      this.cache.delete(path);
      if (e instanceof PackageChange) {
        if (!importing && committed) throw new SaveRace();
        throw e;
      }
      const stat = await adapter.stat(path).catch(() => null);
      if (stat?.size === writtenSize && stat.mtime === stamp) await appendBytes(path, directory(ix.entries, stat.size).buffer).catch(() => undefined);
      throw e;
    }
  }
  add(path: string, files: { name: string; blob: Blob }[], signal?: AbortSignal, initial?: { base: string; text: string }): Promise<void> {
    return this.locked(path, async () => {
      const ix = await this.index(path);
      // A new import commits its pages and original in one directory. Never adopt
      // a different notebook as the base between adding the source and its pages.
      if (initial) {
        if (!ix.packed || ix.text !== initial.base) throw new SaveRace();
        const blob = new Blob([initial.text]);
        if (blob.size > MAX_NOTE_BYTES) throw new NoteSizeLimit();
        files = [...files, { name: NOTE, blob }];
      }
      if (!ix.packed) throw new Error('Not a package');
      await this.append(path, ix, files, signal, initial?.text);
    });
  }
  // Keep the MCP package fingerprint independent of JS property order.
  private async samePackage(ix:Index,base:string,revision:string) {
    if(!ix.packed || ix.text!==base) return false;
    const entries=ix.entries.map(({name,size,offset,crc})=>({name,size,offset,crc}));
    return await shaText(ix.text+JSON.stringify(entries))===revision;
  }

  matchesPackage(path:string,base:string,revision:string) {
    return this.locked(path,async()=>{
      this.invalidate(path);
      return this.samePackage(await this.index(path),base,revision);
    });
  }

  // Only the bounded note record and ZIP directory are appended. Submit them
  // together, leaving the previous complete checkpoint intact on interruption.
  writeLive(path:string,text:string,base:string,revision:string,permit:()=>Promise<boolean>) {
    return this.locked(path,async()=>{
      this.invalidate(path);
      const ix=await this.index(path);
      if(!await this.samePackage(ix,base,revision)) throw new SaveRace();
      const bytes=new TextEncoder().encode(text);
      const entry={name:NOTE,size:bytes.length,crc:crc32(bytes),offset:ix.size};
      const entries=ix.entries.map(e=>e.name===NOTE?entry:e);
      const head=localHeader(NOTE),tail=descriptor(entry);
      const offset=ix.size+head.length+bytes.length+tail.length;
      const blob=new Blob([head,bytes,tail,directory(entries,offset)]);
      if(blob.size>16*1024*1024 || ix.size+blob.size>0xffff0000) throw new NoteSizeLimit();
      const payload=await blob.arrayBuffer();
      const adapter=this.app.vault.adapter;
      const appendBytes=binaryWriter(adapter);
      const stat=await adapter.stat(path);
      if(stat?.size!==ix.size || stat.mtime!==ix.mtime || !await permit()) throw new SaveRace();
      this.invalidate(path);
      await appendBytes(path,payload);
      const saved=await this.index(path);
      if(saved.size!==ix.size+blob.size || saved.text!==text) throw new Error('Incomplete package checkpoint');
    });
  }

  write(path: string, text: string, expected: string, writing?: () => boolean, forImport = false): Promise<void> {
    return this.locked(path, async () => {
      const ix = await this.index(path);
      if (ix.text !== expected) throw new SaveRace();
      if (!ix.packed) throw new Error('Not a package');
      // Canonical notes place source references in the first line. Avoid parsing every
      // stroke to validate the embedded files during autosave. Still accept older JSON.
      const line = text.indexOf('\n');
      const note = (line > 0 && text[line - 1] === ',' && text.startsWith('"pages":[', line + 1)
        ? JSON.parse(text.slice(0, line - 1) + '}') : JSON.parse(text)) as {id:string;sources?:DocSource[]};
      for (const source of note.sources ?? []) {
        if (!source.entry || source.containerId !== note.id) continue;
        for (const name of [source.entry, source.layoutEntry].filter(Boolean)) {
          if (!ix.entries.some(entry => entry.name === name)) throw new Error('An embedded original is missing after sync. Restore the original package before saving.');
        }
      }
      if (text === ix.text) return;
      const blob = new Blob([text]);
      if (blob.size > MAX_NOTE_BYTES) throw new NoteSizeLimit();
      await this.append(path, ix, [{ name: NOTE, blob }], undefined, text, writing, forImport);
    });
  }
  async copy(path: string, target: string, text: string): Promise<void> {
    await this.locked(path, async () => {
      const source = this.app.vault.getAbstractFileByPath?.(path);
      if (source) await this.app.vault.copy(source, target);
      else await this.app.vault.adapter.copy(path, target);
    });
    this.cache.delete(target);
    const ix = await this.index(target);
    await this.write(target, text, ix.text);
  }
}
