// Exercises the real DocumentImporter with an in-memory vault and a transferring PDF worker.
// Does not open or modify the user's Obsidian vault. Run: node scripts/test-pdf-import.mjs
import esbuild from 'esbuild';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

globalThis.window = globalThis;
const stub = `
class El { setText(text){globalThis.__pdfTest.messages.push(text)} empty(){} addEventListener(){} createEl(tag,opts){if(opts?.text)this.setText(opts.text);return new El()} createDiv(){return new El()} }
export class Modal { constructor(){this.contentEl=new El();this.titleEl=new El()} open(){this.onOpen?.()} close(){this.onClose?.()} }
export class FuzzySuggestModal extends Modal {}
export class FileView { constructor(leaf){this.app=leaf.app;} }
export function setIcon(){}
export class Notice { constructor(text){globalThis.__pdfTest.notices.push(text)} }
export class TFile { constructor(path,data){this.path=path;this.name=path.split('/').pop();this.extension=path.split('.').pop();this.stat={size:data.byteLength};this.data=data;} }
export const Platform={isMobile:true};
export const normalizePath=(s)=>s;
export const loadPdfJs=async()=>globalThis.__pdfTest.lib;
`;
mkdirSync('build/pdf-flow', { recursive: true });
await esbuild.build({
  stdin: { contents: "export { DocumentImporter } from './src/plugin/import'; export { TFile } from 'obsidian'; export { HandNoteView } from './src/plugin/view'; export { documentPages } from './src/import/pages'; export { createDocument } from './src/document/model'; export { serializeDocument } from './src/document/codec'; export { notePackages } from './src/storage/note-package';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, outfile: 'build/pdf-flow/importer.mjs', format: 'esm', platform: 'browser', define: { __HN_PRIVATE__: 'true' }, external: ['fs', 'os'],
  plugins: [{ name: 'fake-obsidian', setup(b) {
    b.onResolve({ filter: /editor\/handnote-editor$/ }, () => ({ path:'editor', namespace:'no-dom' }));
    b.onLoad({ filter: /.*/, namespace:'no-dom' }, () => ({ contents: 'export class HandNoteEditor {}' }));
    b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'fake' }));
    b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: stub }));
  } }],
});
const { DocumentImporter, TFile, notePackages, createDocument, serializeDocument, documentPages, HandNoteView } = await import(pathToFileURL(path.resolve('build/pdf-flow/importer.mjs')).href);
const original = new Uint8Array(readFileSync('tests/fixtures/import/sample-3pages.pdf'));

function setup({ pages = 3, failNote = false, failPdf = false } = {}) {
  const files = new Map();
  const state = { notices: [], messages: [], writes: 0, reads: 0, destroyed: 0, active: 0, maxActive: 0, notes: [], trashed: [] };
  globalThis.__pdfTest = state;
  state.lib = { getDocument: ({ data }) => {
    const transferred = structuredClone(data, { transfer: [data.buffer] });
    assert.deepEqual(transferred, original);
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    const destroy = async () => { await new Promise((r) => setTimeout(r, 2)); state.destroyed++; state.active--; };
    const pdf = {
      numPages: pages, destroy,
      getPage: async () => ({ getViewport: () => ({ width: 595, height: 842 }), cleanup() {} }),
    };
    return { promise: failPdf ? Promise.reject(Object.assign(new Error('bad PDF'), { name: 'InvalidPDFException' })) : Promise.resolve(pdf), destroy };
  } };
  const vault = {
    on() {}, getFiles: () => [...files.values()], getAbstractFileByPath: (p) => files.get(p),
    readBinary: async (f) => { state.reads++; return f.data.slice().buffer; },
    createBinary: async (p, data) => {
      assert.equal(state.active, 0, 'PDF inspection worker must already be released');

      const f = new TFile(p, new Uint8Array(data.slice(0)));
      files.set(p, f); state.writes++; return f;
    },
    create: async (p, text) => {
      if (failNote) throw new Error('simulated disk failure');
      const f = new TFile(p,new TextEncoder().encode(text)); files.set(p,f); return f;
    },
  };
  const app = {
    vault,
    fileManager: {
      getAvailablePathForAttachment: async (name) => name,
      trashFile: async (f) => { state.trashed.push(f.path); files.delete(f.path); },
    },
    workspace: { getLeaf: () => ({ openFile: async (f) => { assert.equal(state.active, 0); state.notes.push(JSON.parse(await notePackages(app).read(f.path))); } }) },
  };
  let tick=1;
  vault.modifyBinary=async(f,data)=>{assert.equal(state.active,0);f.data=new Uint8Array(data);f.stat={size:data.byteLength,mtime:tick++};state.writes++;};
  vault.adapter={
    exists:async p=>files.has(p),
    stat:async(p)=>files.has(p)?{type:'file',size:files.get(p).data.length,mtime:files.get(p).stat.mtime??0}:null,
    read:async(p)=>new TextDecoder().decode(files.get(p).data),
    readBinary:async(p)=>files.get(p).data.slice().buffer,
    getResourcePath:()=>{throw Error('test fallback');},
    appendBinary:async(p,b)=>{const f=files.get(p),bytes=new Uint8Array(f.data.length+b.byteLength);bytes.set(f.data);bytes.set(new Uint8Array(b),f.data.length);f.data=bytes;f.stat={size:bytes.length,mtime:tick++};},
  };
  const plugin = { app, reading: { flush() {} }, recovery: { async backup() {}, async clearJournal() {}, async writeJournal(entry) { state.journal = entry; } }, settings: { deviceId: 'test', importFolder: '' }, register() {}, registerEvent() {}, views: () => [], ensureFolderOf: async () => {}, newNotePath: (n) => { let name=`${n}.handnote`,i=2;while(files.has(name))name=`${n} ${i++}.handnote`;return name; } };
  return { importer: new DocumentImporter(plugin), state, files, app, plugin };
}
const picked = () => ({ file: new File([original], 'sample.pdf') });

test('400 MiB placeholder: reads only 2 KiB, explains empty header, never loads PDF.js or writes files', async () => {
  const { importer, state } = setup();
  const slices = [];
  const file = { name: 'test_400mb.pdf', size: 400 * 1024 * 1024, slice(start, end) {
    slices.push([start, end]);
    assert.ok(end <= 2048, 'must reject before reading the whole placeholder');
    return new Blob([new Uint8Array(end - start)]);
  } };
  assert.equal(await importer.run({ file }, null), null);
  assert.deepEqual(slices, [[0, 2048]]);
  assert.match(state.messages.join('\n'), /zero bytes|空数据/);
  assert.match(state.messages.join('\n'), /419430400 bytes \(first 2048 bytes checked\)/);
  assert.doesNotMatch(state.messages.join('\n'), /200 MB/);
  assert.equal(state.writes, 0);
  assert.equal(state.notes.length, 0);
  assert.equal(state.maxActive, 0);
});

test('header preflight preserves PDF content detection regardless of filename', async () => {
  const { importer, state } = setup();
  assert.equal((await importer.run({ file: new File([original], 'misnamed.docx') }, null)).count, 3);
  assert.equal(state.notes[0].sources[0].path, 'misnamed.handnote');
});

test('incomplete header read reports a read failure without loading or storing the source', async () => {
  const { importer, state } = setup();
  const slices = [];
  const file = { name: 'download.pdf', size: 400 * 1024 * 1024, slice(start, end) {
    slices.push([start, end]);
    return new Blob([new Uint8Array(10)]);
  } };
  assert.equal(await importer.run({ file }, null), null);
  assert.deepEqual(slices, [[0, 2048]]);
  assert.match(state.messages.join('\n'), /incomplete file read/);
  assert.doesNotMatch(state.messages.join('\n'), /zero bytes|空数据/);
  assert.equal(state.writes, 0);
  assert.equal(state.maxActive, 0);
});

test('device PDF: transfer, destroy, package exact original and all 2001 pages', async () => {
  const { importer, state, app, files } = setup({ pages: 2001 });
  assert.equal((await importer.run(picked(), null)).count, 2001);
  assert.equal(state.writes, 1);
  assert.equal(state.destroyed, 1);
  const note = state.notes[0];
  assert.equal(note.pages.length, 2001);
  assert.equal(note.pages.at(-1).doc.n, 2001);
  assert.equal(note.sources[0].size, original.byteLength);
  assert.equal(note.sources[0].sha256, createHash('sha256').update(original).digest('hex'));
  assert.equal(note.version,8);
  assert.deepEqual(new Uint8Array(await notePackages(app).entry(note.sources[0].path,note.sources[0].entry)), original);
  assert.deepEqual([...files.keys()], ['sample.handnote']);
});

test('vault and device PDFs are packaged without changing the existing source', async () => {
  const { importer, state, files } = setup();
  const f = new TFile('original.pdf', original);
  files.set(f.path, f);
  assert.equal((await importer.run({ vault: f }, null)).count, 3);
  assert.equal((await importer.run(picked(), null)).count, 3);
  assert.equal(state.writes, 2);
  assert.ok(state.notes[1].sources[0].entry);
  assert.ok(state.notes[1].sources[0].path.endsWith('.handnote'));
  assert.equal(f.data.byteLength, original.byteLength);
});

test('page overflow and invalid PDFs fail before creating a stored original or note', async () => {
  for (const opts of [{ pages: 10001 }, { failPdf: true }]) {
    const { importer, state } = setup(opts);
    assert.equal(await importer.run(picked(), null), null);
    assert.equal(state.writes, 0);
    assert.equal(state.notes.length, 0);
    assert.equal(state.destroyed, 1);
  }
});

test('failure creating the package leaves unrelated originals untouched', async () => {
  const { importer, state, files } = setup({ failNote: true });
  const keep = new TFile('unrelated.pdf', new Uint8Array([1]));
  files.set(keep.path, keep);
  assert.equal(await importer.run(picked(), null), null);
  assert.deepEqual(state.trashed, []);
  assert.ok(files.has(keep.path));
});

// Use the actual view save queue and package writer. Only the editor UI is stubbed.
async function existingNote({app, plugin}) {
  const view = new HandNoteView({app}, plugin);
  view.doc = createDocument();
  view.baseText = serializeDocument(view.doc);
  view.baseRevision = view.doc.revision;
  view.file = await app.vault.create('existing.handnote', view.baseText);
  view.editor = {
    setStatus() {}, commitPending() {},
    insertDocumentPages(source,sizes) {
      view.doc.sources = { [source.id]: source };
      view.doc.pages.push(...documentPages(source, sizes));
      view.markDirty();
      return 1;
    },
  };
  return view;
}

test('intermittent mobile stats during both import paths and insertion into an existing note', async () => {
  for (const kind of ['vault', 'device', 'insert']) {
    const { app, files, importer, state, plugin } = setup();
    const pdf = new TFile('untouched.pdf', original.slice());
    files.set(pdf.path, pdf);
    const into = kind === 'insert' ? await existingNote({app,plugin}) : null;
    const adapter = app.vault.adapter, append = adapter.appendBinary, observe = adapter.stat;
    let writes = 0, pending = 0;
    adapter.appendBinary = async (p,b) => { await append(p,b); writes++; pending = 1; };
    adapter.stat = async p => {
      const file = files.get(p);
      if (pending === 1 && writes === 2) { pending++; return null; }
      if (pending && ++pending === 3) { file.stat.mtime++; pending = 0; }
      return observe(p);
    };
    const result = await importer.run(kind === 'vault' ? { vault:pdf } : picked(), into);
    assert.equal(result?.count,3, kind);
    const entry = into ? Object.values(into.doc.sources)[0] : state.notes[0].sources[0];
    assert.deepEqual(new Uint8Array(await notePackages(app).entry(entry.path,entry.entry)), original);
    if (into) {
      notePackages(app).invalidate(into.file.path);
      assert.equal(await notePackages(app).read(into.file.path),serializeDocument(into.doc));
      assert.equal(into.doc.pages.length,4);
      assert.equal(into.dirty,false);
    }
    assert.deepEqual(pdf.data,original);
    assert.deepEqual(state.trashed,[]);
  }
});

test('failure saving inserted pages reports failure, keeps a recoverable journal and the old checkpoint', async () => {
  const env = setup(), into = await existingNote(env);
  const { app, importer, state } = env;
  const adapter = app.vault.adapter, append = adapter.appendBinary;
  const before = into.baseText;
  let interrupted = false;
  adapter.appendBinary = async (p,b) => {
    if (into.dirty && !interrupted) { interrupted = true; throw Error('disk full at page save'); }
    await append(p,b);
  };
  assert.equal(await importer.run(picked(), into), null);
  await into.saving;
  assert.ok(interrupted && into.dirty);
  assert.doesNotMatch(state.notices.join(' '), /已导入|Imported 3/);
  assert.match(state.messages.join(' '), /disk full at page save/);
  assert.equal(JSON.parse(state.journal.content).pages.length, 4);
  assert.equal(await notePackages(app).read(into.file.path), before);
  await into.flush();
  assert.equal(JSON.parse(await notePackages(app).read(into.file.path)).pages.length, 4);
  assert.equal(into.dirty, false);
});

test('a same-size external change during import preserves the replacement even at a new path', async () => {
  const { importer, state, files, app } = setup();
  const adapter = app.vault.adapter, append = adapter.appendBinary, observe = adapter.stat;
  let changed, checks = 0, writes = 0;
  adapter.appendBinary = async (p,b) => { await append(p,b); writes++; };
  adapter.stat = async p => {
    if (writes === 1 && ++checks === 2) {
      const target = files.get(p);
      target.data[0] ^= 1;
      target.stat.mtime++;
      changed = target.data.slice();
    }
    return observe(p);
  };
  assert.equal(await importer.run(picked(), null), null);
  assert.equal(writes,1);
  assert.deepEqual(state.trashed,[]);
  assert.deepEqual(files.get('sample.handnote').data, changed);
  assert.match(state.messages.join(' '),/Package changed during append \(content\)/);
});

test('replacement before conversion or an error after commit never trashes the notebook', async () => {
  for (const stage of ['convert', 'open']) {
    const { app, importer, state, files } = setup();
    const create = app.vault.create;
    const other = serializeDocument(createDocument());
    if (stage === 'convert') app.vault.create = p => create(p, other);
    else app.workspace.getLeaf = () => ({ openFile: async () => { throw Error('cannot open tab'); } });
    assert.equal(await importer.run(picked(), null), null);
    assert.deepEqual(state.trashed, []);
    const path = 'sample.handnote';
    assert.ok(files.has(path));
    if (stage === 'convert') {
      assert.equal(state.writes, 0);
      assert.equal(await app.vault.adapter.read(path), other);
    } else {
      const store = notePackages(app);
      store.invalidate(path);
      const doc = JSON.parse(await store.read(path));
      assert.equal(doc.pages.length, 3);
      assert.deepEqual(new Uint8Array(await store.entry(path,doc.sources[0].entry)), original);
    }
  }
});

test('simultaneous import commands are serialized', async () => {
  const { importer, state } = setup();
  await Promise.all([importer.run(picked(), null), importer.run(picked(), null)]);
  assert.equal(state.maxActive, 1);
  assert.equal(state.notes.length, 2);
  assert.equal(state.writes, 2);
});
