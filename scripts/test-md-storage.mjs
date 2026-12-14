// Real annotation storage/rename code, with only Obsidian's filesystem and view shell replaced.
import esbuild from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
await mkdir('build/md-storage', { recursive: true });
const obsidian = `
export class TFile { constructor(path) { this.path = path; } }
export class TFolder { constructor(path) { this.path = path; } }
export class FileView {}
export class MarkdownView {}
export class Notice { constructor(message) {} }
export const Platform = { isDesktopApp: false };
export const editorInfoField = {};
`;
await esbuild.build({ stdin: { contents: `
export { InkFileStore } from './src/inkmd/ink-file';
export { MdInkManager } from './src/inkmd/md-ink-manager';
export { createDocument } from './src/document/model';
export { serializeDocument, parseDocument } from './src/document/codec';
export { TFile, TFolder, MarkdownView } from 'obsidian';`, resolveDir: process.cwd() },
  outfile: 'build/md-storage/module.mjs', bundle: true, format: 'esm', platform: 'node',
  plugins: [{ name: 'host-shell', setup(build) {
    build.onResolve({ filter: /plugin\/md-export$/ }, () => ({ path: 'export', namespace: 'export-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'export-stub' }, () => ({ contents: 'export function openMarkdownExport() {}' }));
    build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
    build.onResolve({ filter: /(?:plugin\/view|\.\/md-ink-layer)$/ }, () => ({ path: 'view', namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: path === 'obsidian' ? obsidian : `
export class MdInkLayer {
 constructor(md,view,store){this.md=md;this.view=view;this.store=store;this.file=md.file;}
 setDocument(doc,ro){this.doc=doc;this.ro=ro;} setStatus(){} refreshAnchors(){}
 get hasUnsavedChanges(){return this.store.hasUnsavedChanges;}
 async flush(){await this.store.flush();} async close(){await this.store.dispose();}
} export class RecoveryModal { open() {} }
export const countStrokes = d => d.pages.reduce((n,p) => n+p.strokes.length,0);
export const peekRevision = s => s ? JSON.parse(s.split('\\n')[0].replace(/,\\s*$/, '') + '}').revision ?? 0 : 0;` }));
  } }], logLevel: 'silent' });
const { InkFileStore, MdInkManager, createDocument, serializeDocument, parseDocument, TFile, TFolder, MarkdownView } = await import('../build/md-storage/module.mjs');
globalThis.window = globalThis;

function fixture() {
  const files = new Map(), text = new Map(), events = new Map();
  const vault = {
    getAbstractFileByPath: path => files.get(path) ?? null,
    getFiles: () => [...files.values()].filter(f => f instanceof TFile),
    on(name, fn) { events.set(name, [...(events.get(name) ?? []), fn]); return {}; },
    async create(path, data) { assert.ok(!files.has(path), `must not overwrite ${path}`); const f = new TFile(path); files.set(path, f); text.set(path, data); return f; },
    async trash(file, system) {
      assert.equal(system, false);
      files.delete(file.path); text.delete(file.path);
      for (const fn of events.get('delete') ?? []) fn(file);
    },
    async createFolder(path) { assert.ok(!files.has(path)); const f = new TFolder(path); files.set(path, f); return f; },
    async process(file, fn) { text.set(file.path, fn(text.get(file.path))); },
    async rename(file, to) {
      assert.ok(!files.has(to), `must not overwrite ${to}`);
      const old = file.path;
      for (const [path, f] of [...files]) if (path === old || (file instanceof TFolder && path.startsWith(old + '/'))) {
        const next = to + path.slice(old.length); files.delete(path); f.path = next; files.set(next, f);
        if (text.has(path)) { text.set(next, text.get(path)); text.delete(path); }
      }
      for (const fn of events.get('rename') ?? []) fn(file, old);
    },
  };
  vault.adapter = { exists: async p => files.has(p), read: async p => { if (!text.has(p)) throw Error('missing'); return text.get(p); }, rename: async (a,b) => vault.rename(files.get(a),b) };
  const app = { vault, workspace: { onLayoutReady() {}, on() {}, getLeavesOfType: () => [] } };
  const recovery = { async backup() {}, async clearJournal() {}, async readJournal() { return null; }, async writeJournal() {} };
  const store = (md, hooks = {}) => new InkFileStore(app, recovery, () => 'test-device', md, { status() {}, beforeSave() {}, reloaded() {}, ...hooks });
  const manager = new MdInkManager({ app, recovery, settings: { deviceId: 'test', editor: {} }, manifest: { version: 'test' }, registerEditorExtension() {}, registerEvent() {}, addTranslatedCommand() {}, registerView() {}, register() {} });
  manager.start();
  return { files, text, vault, store, manager, recovery };
}
function ink(md) { const doc = createDocument(); doc.annotates = md; return serializeDocument(doc); }

test('workspace restore reads each visible annotated Markdown file once, postponing hidden tabs', async () => {
  const f = fixture();
  const md = Object.assign(new MarkdownView(), { file: await f.vault.create('restore.md', 'body'),
    getMode: () => 'source', containerEl: { getClientRects: () => [] } });
  const leaf = { view: md };
  md.leaf = leaf;
  const workspace = f.manager.plugin.app.workspace;
  workspace.getLeavesOfType = () => [leaf];
  const view = {};
  f.manager.editorViewOf = () => view;
  const doc = createDocument();
  doc.annotates = md.file.path;
  doc.pages[0].items = [{ id: 'label', type: 'text', text: 'label' }];
  const sidecar = await f.vault.create('restore.md.handnote', serializeDocument(doc));
  const original = f.vault.adapter.read;
  let reads = 0;
  f.vault.adapter.read = async path => { if (path === sidecar.path) reads++; return original(path); };
  f.manager.autoOpen();
  await f.manager.toggleQueue;
  assert.equal(reads, 0);
  workspace.activeLeaf = leaf;
  f.manager.autoOpen();
  f.manager.autoOpen();
  await f.manager.toggleQueue;
  assert.equal(reads, 1);
  assert.equal(f.manager.layers.get(view).doc.pages[0].items[0].text, 'label');
  await f.manager.close(view);
  for (const content of ['', 'invalid json', ink(md.file.path)]) {
    f.text.set(sidecar.path, content);
    assert.equal(await f.store(md.file.path).load(true), null);
    assert.equal(f.text.get(sidecar.path), content);
  }
});

test('new annotations are beside Markdown and do not change Markdown text', async () => {
  const f = fixture(); await f.vault.create('Notes/a.md', '# Original');
  const s = f.store('Notes/a.md'); await s.load(); s.markDirty(); await s.flush();
  assert.ok(f.files.has('Notes/a (HandNote).handnote')); assert.equal(f.text.get('Notes/a.md'), '# Original');
  assert.equal(parseDocument(f.text.get(s.path)).doc.annotates, 'Notes/a.md'); await s.dispose();
});
test('an unreadable annotation is never replaced with an empty note or overwritten on flush', async () => {
  const f = fixture(), path = 'blocked.md.handnote', original = ink('blocked.md');
  await f.vault.create(path, original);
  const s = f.store('blocked.md'); await s.load(); s.doc.pages[0].width += 25; s.markDirty();
  const read = f.vault.adapter.read;
  f.vault.adapter.read = () => Promise.reject(Error('Test adapter denied read'));
  const second = f.store('blocked.md');
  assert.equal(await second.load(), null);
  assert.equal(second.readOnly, true);
  await s.flush();
  assert.equal(s.hasUnsavedChanges, true);
  assert.equal(f.text.get(path), original);
  f.vault.adapter.read = read;
  await s.dispose(); await second.dispose();
});
test('a raced sync version stays on disk until its conflict copy succeeds', async () => {
  const f = fixture(), md = 'race.md', original = ink(md);
  await f.vault.create(md + '.handnote', original);
  const s = f.store(md); await s.load();
  const theirDoc = parseDocument(original).doc;
  theirDoc.revision = 8; theirDoc.pages[0].width = 801;
  const theirs = serializeDocument(theirDoc);
  const process = f.vault.process, create = f.vault.create;
  let first = true;
  f.vault.process = async (file, fn) => {
    if (first) { first = false; f.text.set(file.path, theirs); }
    return process(file, fn);
  };
  f.vault.create = async () => { throw Error('Test adapter denied conflict copy'); };
  s.doc.pages[0].width = 975; s.markDirty(); await s.flush();
  assert.equal(f.text.get(s.path), theirs); assert.ok(s.hasUnsavedChanges);
  f.vault.create = create; await s.flush();
  const copy = [...f.text.keys()].find(path => path.includes('(conflict '));
  assert.equal(f.text.get(copy), theirs);
  const committed = parseDocument(f.text.get(s.path)).doc;
  assert.equal(committed.revision, 9); assert.equal(committed.pages[0].width, 975);
  await s.dispose();
});
test('final flush persists a new edit arriving during an earlier write', async () => {
  const f = fixture(), md = 'last.md';
  await f.vault.create(md + '.handnote', ink(md));
  const s = f.store(md); await s.load(); s.doc.pages[0].width = 774; s.markDirty();
  const process = f.vault.process;
  let first = true;
  f.vault.process = async (file, fn) => {
    await process(file, fn);
    if (first) { first = false; s.doc.pages[0].width = 809; s.markDirty(); }
  };
  await s.dispose();
  assert.equal(parseDocument(f.text.get(s.path)).doc.pages[0].width, 809);
  assert.equal(s.hasUnsavedChanges, false);
});
test('legacy annotations migrate byte-for-byte on first open', async () => {
  const f = fixture(), content = ink('Notes/a.md'); await f.vault.create('Notes/a.md', '# Original');
  await f.vault.create('HandNote annotations/Notes/a.handnote', content);
  const s = f.store('Notes/a.md'); assert.ok(await s.load());
  assert.equal(s.path, 'Notes/a (HandNote).handnote'); assert.equal(f.text.get(s.path), content);
  assert.ok(!f.files.has('HandNote annotations/Notes/a.handnote')); await s.dispose();
});
test('slow pen stroke blocks both scheduled persistence jobs; cancel retries, flush persists immediately', async () => {
  const f = fixture();
  let writing = true, preparations = 0, journals = 0;
  f.recovery.writeJournal = async () => { journals++; };
  const s = f.store('pen.md', { isWriting: () => writing, beforeSave() { preparations++; } });
  await s.load(); s.markDirty();
  await new Promise(resolve => setTimeout(resolve, 1300));
  assert.equal(preparations, 0); assert.equal(journals, 0); assert.ok(!f.files.has(s.path));
  writing = false; // cancelled stroke: no additional markDirty call
  await new Promise(resolve => setTimeout(resolve, 1400));
  assert.equal(journals, 1); assert.ok(f.files.has(s.path));
  writing = true; s.doc.pages[0].width = 898; s.markDirty();
  await s.flush(); assert.equal(parseDocument(f.text.get(s.path)).doc.pages[0].width, 898);
  await s.dispose();
});
test('a normal HandNote at the destination is never opened as Markdown ink or overwritten', async () => {
  const f = fixture(), ordinary = serializeDocument(createDocument());
  await f.vault.create('a.md.handnote', ordinary); await f.vault.create('HandNote annotations/a.handnote', ink('a.md'));
  assert.equal(await f.store('a.md').load(), null); assert.equal(f.text.get('a.md.handnote'), ordinary);
  assert.ok(f.files.has('HandNote annotations/a.handnote'));
});
test('Markdown file rename moves annotations and updates only the header', async () => {
  const f = fixture(), content = ink('a.md'); const md = await f.vault.create('a.md', 'original');
  await f.vault.create('a.md.handnote', content); await f.vault.rename(md, 'b.md'); await f.manager.renameQueue;
  assert.ok(!f.files.has('a.md.handnote')); const result = f.text.get('b.md.handnote');
  assert.equal(parseDocument(result).doc.annotates, 'b.md'); assert.equal(result.slice(result.indexOf('\n')), content.slice(content.indexOf('\n')));
});
test('folder rename keeps colocated annotations and follows legacy annotations', async () => {
  const f = fixture(); const folder = await f.vault.createFolder('Old');
  await f.vault.create('Old/a.md', 'a'); await f.vault.create('Old/a.md.handnote', ink('Old/a.md'));
  await f.vault.create('Old/b.md', 'b'); await f.vault.create('HandNote annotations/Old/b.handnote', ink('Old/b.md'));
  await f.vault.rename(folder, 'New'); await f.manager.renameQueue;
  assert.equal(parseDocument(f.text.get('New/a.md.handnote')).doc.annotates, 'New/a.md');
  assert.equal(parseDocument(f.text.get('New/b (HandNote).handnote')).doc.annotates, 'New/b.md');
  assert.ok(![...f.files.keys()].some(p => p.startsWith('Old/')));
});
test('open dirty annotations follow a folder rename without recreating its old path', async () => {
  const f = fixture(), folder = await f.vault.createFolder('Old'), md = await f.vault.create('Old/a.md', 'a');
  await f.vault.create('Old/a.md.handnote', ink('Old/a.md')); const s = f.store('Old/a.md'); await s.load(); s.markDirty();
  f.manager.layers.set({}, { file: md, get storePath() { return s.path; }, moved: (md,p) => s.moved(md,p), flush: () => s.flush() });
  await f.vault.rename(folder, 'New'); await f.manager.renameQueue;
  assert.equal(s.path, 'New/a.md.handnote'); assert.equal(parseDocument(f.text.get(s.path)).doc.annotates, 'New/a.md');
  assert.ok(![...f.files.keys()].some(p => p === 'Old' || p.startsWith('Old/'))); await s.dispose();
});
test('rename collision keeps both annotation files intact', async () => {
  const f = fixture(), old = ink('a.md'), other = ink('b.md');
  const md = await f.vault.create('a.md', 'a'); await f.vault.create('a.md.handnote', old); await f.vault.create('b.md.handnote', other);
  await f.vault.rename(md, 'b.md'); await f.manager.renameQueue;
  assert.equal(f.text.get('a.md.handnote'), old); assert.equal(f.text.get('b.md.handnote'), other);
});


test('public MD tab ownership: first tab keeps writing, second tab is read-only',async()=>{
  const f=fixture();const file=await f.vault.create('Notes/shared.md','# original');
  const md=()=>Object.assign(new MarkdownView(),{file,getMode:()=> 'source'});
  const a=md(),b=md(),ea={},eb={};f.manager.editorViewOf=v=>v===a?ea:eb;
  await f.manager.toggle(a);const first=f.manager.layers.get(ea);first.store.doc.pages[0].width=812;first.store.markDirty();
  await first.flush();await f.manager.toggle(b);assert.equal(f.manager.layers.size,2);assert.equal(first.ro,false);
  const second=f.manager.layers.get(eb);assert.equal(second.ro,true);assert.equal(second.doc.pages[0].width,812);
  assert.equal(a.file,file);assert.equal(b.file,file);assert.equal(f.text.get(file.path),'# original');await f.manager.close(eb);await f.manager.close(ea);
});

test('simultaneous annotation opens are serialized into one writer',async()=>{
  const f=fixture();const file=await f.vault.create('a.md','text');
  const a=Object.assign(new MarkdownView(),{file,getMode:()=> 'source'}),b=Object.assign(new MarkdownView(),{file,getMode:()=> 'source'});
  const ea={},eb={};f.manager.editorViewOf=v=>v===a?ea:eb;
  await Promise.all([f.manager.toggle(a),f.manager.toggle(b)]);assert.equal(f.manager.layers.size,2);assert.equal(f.manager.layers.get(ea).ro,false);assert.equal(f.manager.layers.get(eb).ro,true);await f.manager.close(eb);await f.manager.close(ea);
});

test('deleting Markdown trashes only its own modern and legacy annotations', async () => {
  for (const [modern, legacy] of [[true, true], [false, true], [true, false]]) {
    const f = fixture(), md = await f.vault.create('a.md', '# a');
    await f.vault.create('a.md.handnote', modern ? ink('a.md') : serializeDocument(createDocument()));
    await f.vault.create('HandNote annotations/a.handnote', ink(legacy ? 'a.md' : 'other.md'));
    await f.vault.trash(md, false);
    await f.manager.renameQueue;
    assert.equal(f.files.has('a.md.handnote'), !modern);
    assert.equal(f.files.has('HandNote annotations/a.handnote'), !legacy);
  }
});

test('delete waits for a closing tab to save its final annotation', async () => {
  const f = fixture(), md = await f.vault.create('a.md', '# a');
  const store = f.store(md.path);
  await store.load(); store.markDirty();
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const view = {};
  f.manager.layers.set(view, { file: md, close: async () => { await gate; await store.dispose(); } });
  const closing = f.manager.close(view);
  await f.vault.trash(md, false);
  await Promise.resolve();
  finish();
  await closing;
  await f.manager.renameQueue;
  assert.ok(!f.files.has('a (HandNote).handnote'));
});

test('new annotation names follow rename and trash without touching standalone notes', async () => {
  const f = fixture(), md = await f.vault.create('a.md', '# a');
  const standalone = serializeDocument(createDocument());
  await f.vault.create('a.handnote', standalone);
  await f.vault.create('a (HandNote).handnote', ink('a.md'));
  await f.vault.rename(md, 'b.md'); await f.manager.renameQueue;
  assert.equal(parseDocument(f.text.get('b (HandNote).handnote')).doc.annotates, 'b.md');
  await f.vault.trash(md, false); await f.manager.renameQueue;
  assert.ok(!f.files.has('b (HandNote).handnote'));
  assert.equal(f.text.get('a.handnote'), standalone);
});
