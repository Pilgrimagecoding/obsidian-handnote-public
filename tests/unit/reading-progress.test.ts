import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App, TFile } from 'obsidian';
import { isReadingFile, ReadingProgress } from '../../src/storage/reading-progress';

const file = { path: 'Class/private-name.handnote' } as TFile;
const pos = (p: number) => ({ board: false, pageId: 'p' + p, pageIndex: p - 1, x: 150, y: 600, zoom: 2, viewWidth: 900 });

function device(files = new Map<string, string>()) {
  const local = new Map<string, unknown>();
  const entry = (path: string) => ({ path, name: path.split('/').pop(), stat: { size: files.get(path)!.length } });
  let warnings = 0, reads = 0, writes = 0;
  const vault = {
    getFolderByPath() { reads++; return files.size ? { children: Array.from(files.keys(), entry) } : null; },
    getFileByPath(path: string) { return files.has(path) ? entry(path) : null; },
    createFolder: async () => {},
    read: async (f: TFile) => files.get(f.path)!,
    create: async (path: string, data: string) => {
      assert.match(path, /^HandNote Sync\/reading-[0-9a-f]{32}\.json$/);
      assert.ok(!files.has(path));
      files.set(path, data);
      writes++;
    },
    process: async (f: TFile, fn: (s: string) => string) => {
      files.set(f.path, fn(files.get(f.path)!));
      writes++;
    },
  };
  const app = { vault, loadLocalStorage: (k: string) => local.get(k), saveLocalStorage: (k: string, v: unknown) => local.set(k, v) } as unknown as App;
  const start = () => new ReadingProgress(app, () => warnings++);
  const progress = start();
  const open = async (board = false, doc = 'doc', f = file) => {
    const hooks = await progress.forNote(f, doc, board);
    return { initial: hooks.loadPosition!(), move: hooks.savePosition! };
  };
  return { app, files, vault, local, start, progress, open, stats: () => ({ warnings, reads, writes }) };
}

test('Reading: default preserves old device camera, opt-out and boards never access vault files', async () => {
  const a = device();
  a.local.set('handnote:position:' + file.path, pos(3));
  assert.deepEqual((await a.open()).initial, pos(3));
  (await a.open()).move(pos(4));
  a.progress.configure(false, true);
  assert.equal(a.start().sync, false);
  const off = await a.open();
  assert.equal(off.initial, null);
  off.move(pos(5));
  a.progress.configure(true, false);
  assert.equal((await a.open()).initial?.pageId, 'p4');
  a.progress.configure(true, true);
  const board = await a.open(true);
  assert.equal(board.initial, null);
  board.move({ ...pos(1), board: true });
  await a.progress.flush();
  assert.equal((await a.open(true)).initial?.zoom, 2);
  assert.deepEqual(a.stats(), { warnings: 0, reads: 0, writes: 0 });
});

test('Reading: a malformed local device ID is replaced once and only a safe filename is used', async () => {
  const a = device();
  a.local.set('handnote:readingDevice', ['../other']);
  a.progress.configure(true, true);
  const note = await a.open();
  note.move(pos(2));
  await a.progress.flush();
  const id = a.local.get('handnote:readingDevice');
  assert.equal(typeof id, 'string');
  assert.match(String(id), /^[a-f0-9]{32}$/);
  note.move(pos(3));
  await a.progress.flush();
  assert.deepEqual([...a.files.keys()], ['HandNote Sync/reading-' + String(id) + '.json']);
  assert.equal(a.stats().writes, 2);
});

test('Reading: two-way page handoff, independent zoom, delayed offline sync, rename and no note content', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => ++now);
  const a = device(), b = device();
  a.progress.configure(true, true);
  b.progress.configure(true, true);
  const ipad = await a.open();
  ipad.move(pos(22));
  ipad.move(pos(35));
  await a.progress.flush();
  assert.equal(a.stats().writes, 1);
  const [[path, json]] = [...a.files];
  assert.deepEqual(JSON.parse(json).marks, [{ docId: 'doc', pageId: 'p35', pageIndex: 34, at: 1002 }]);
  const pc = await b.open();
  assert.equal(pc.initial, null);
  b.files.set(path, json);
  const resumed = await b.open(false, 'doc', { path: 'moved.handnote' } as TFile);
  assert.equal(resumed.initial.target.pageId, 'p35');
  assert.equal(resumed.initial.local, null);
  resumed.move({ ...pos(68), zoom: 1.25 });
  await b.progress.flush();
  assert.equal(b.files.size, 2);
  assert.equal(b.files.get(path), json);
  const [other, remote] = [...b.files].find(([k]) => k !== path)!;
  a.files.set(other, remote);
  const next = await a.open();
  assert.equal(next.initial.target.pageId, 'p68');
  assert.equal(next.initial.local.zoom, 2);
  assert.equal((await a.open(false, 'unrelated')).initial, null);
  next.move(pos(2));
  await a.progress.flush();
  a.files.set(other, remote); // stale replica arrives last
  assert.equal((await a.open()).initial.pageId, 'p2');
  assert.equal((await b.open(false, 'doc', {path:'moved.handnote'} as TFile)).initial.zoom, 1.25);
});

test('Reading: enabling sync on a stationary page 4 hands it off without another page turn', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const pc = device(), tablet = device(pc.files);
  const session = await pc.open();
  session.move(pos(4));
  await pc.progress.flush();
  assert.equal(pc.files.size, 0);
  now = 5000;
  pc.progress.configure(true, true);
  await pc.progress.shareSavedPage(file, 'doc');
  assert.equal(pc.files.size, 1);
  assert.deepEqual(JSON.parse([...pc.files.values()][0]).marks, [{ docId:'doc', pageId:'p4', pageIndex:3, at:1000 }]);
  tablet.progress.configure(true, true);
  assert.equal((await tablet.open()).initial.target.pageId, 'p4');
  assert.equal((await pc.open()).initial.y, 600);
  await pc.progress.flush();
  assert.equal(pc.stats().writes, 1);
});

test('Reading: with no active editor only the reopened note is seeded, never a board or legacy position', async () => {
  const pc = device();
  const other = {path:'other.handnote'} as TFile;
  (await pc.open(false, 'other', other)).move(pos(2));
  (await pc.open()).move(pos(4));
  pc.progress.configure(true, true);
  await pc.progress.shareSavedPage(file, 'wrong-id');
  assert.equal(pc.files.size, 0);
  assert.equal((await pc.open()).initial.pageId, 'p4');
  await pc.progress.flush();
  const marks = JSON.parse([...pc.files.values()][0]).marks;
  assert.deepEqual(marks.map(m => m.docId), ['doc']);
  pc.local.set('handnote:position:' + other.path, pos(8));
  await pc.open(false, 'other', other);
  (await pc.open(true, 'board', other)).move({ ...pos(1), board:true });
  await pc.progress.shareSavedPage(other, 'board');
  assert.equal(pc.stats().writes, 1);
});

test('Reading: an older screen enabling sync later cannot displace a newer page', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const pc = device(), tablet = device(pc.files);
  (await tablet.open()).move(pos(1));
  now = 2000;
  pc.progress.configure(true, true);
  (await pc.open()).move(pos(4));
  await pc.progress.flush();
  now = 3000;
  tablet.progress.configure(true, true);
  await tablet.progress.shareSavedPage(file, 'doc');
  assert.equal((await tablet.open()).initial.target.pageId, 'p4');
  assert.equal((await pc.open()).initial.pageId, 'p4');
});

test('Reading: only the expected progress filenames trigger a refresh', () => {
  const name = 'reading-' + 'a'.repeat(32) + '.json';
  assert.equal(isReadingFile('HandNote Sync/' + name), true);
  for (const path of [name, 'other/' + name, 'HandNote Sync/sub/' + name, 'HandNote Sync/notes.json', 'HandNote Sync/' + name + '.tmp']) {
    assert.equal(isReadingFile(path), false);
  }
});

test('Reading: hiding, opting out or closing the note cancels a remote lookup already in flight', async () => {
  const a = device(), b = device(a.files);
  a.progress.configure(true, true);
  b.progress.configure(true, true);
  const session = await b.progress.forNote(file, 'doc', false);
  session.loadPosition!();
  (await a.open()).move(pos(4));
  await a.progress.flush();
  const calls: string[] = [];
  const editor = { readingBusy:false, followReadingPage: (id: string) => { calls.push(id); return pos(4); } };
  const originalRead = b.vault.read;
  let visible = true;
  for (const reason of ['hide','close','switch']) {
    let release!: () => void, started!: () => void;
    const reading = new Promise<void>(r => { started = r; });
    const gate = new Promise<void>(r => { release = r; });
    b.vault.read = async f => { started(); await gate; return originalRead(f); };
    session.refresh(editor, () => visible);
    await reading;
    if (reason === 'hide') visible = false;
    if (reason === 'close') session.cancel();
    if (reason === 'switch') { b.progress.configure(true, false); b.progress.configure(true, true); }
    release();
    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(calls, []);
    visible = true;
  }
  b.vault.read = originalRead;
  for (let i = 0; i < 10; i++) session.refresh(editor, () => visible);
  await new Promise(r => setTimeout(r, 350));
  session.refresh(editor, () => visible);
  await new Promise(r => setTimeout(r, 350));
  assert.deepEqual(calls, ['p4']);
  assert.equal(b.stats().writes, 0);
  assert.equal(b.stats().reads, 6); // initial, three invalidations, one burst, one replay
});

test('Reading: a newer local turn wins even when the remote result arrives later', async () => {
  const a = device(), b = device(a.files);
  a.progress.configure(true, true);
  b.progress.configure(true, true);
  const session = await b.progress.forNote(file, 'doc', false);
  session.loadPosition!();
  const now = Date.now();
  const source = await a.progress.forNote(file, 'doc', false);
  source.savePosition!(pos(4), now - 1000);
  await a.progress.flush();
  const read = b.vault.read;
  let calls = 0;
  b.vault.read = async f => {
    session.savePosition!(pos(5), now);
    return read(f);
  };
  session.refresh({readingBusy:false, followReadingPage: () => { calls++; return pos(4); }}, () => true);
  await new Promise(r => setTimeout(r, 350));
  await b.progress.flush();
  assert.equal(calls, 0);
  assert.equal(b.local.get('handnote:position:' + file.path).pageId, 'p5');
});

test('Reading: stopping sync discards queued work and ignores pending remote restore', async () => {
  const a = device(), b = device(a.files);
  a.progress.configure(true, true);
  b.progress.configure(true, true);
  (await a.open()).move(pos(7));
  await a.progress.flush();
  const waiting = await b.progress.forNote(file, 'doc', false);
  a.progress.configure(true, false);
  b.progress.configure(true, false);
  assert.equal(waiting.loadPosition!(), null);
  b.progress.configure(true, true);
  (await b.open()).move(pos(3));
  b.progress.configure(true, false);
  await b.progress.flush();
  assert.equal(b.stats().writes, 0);
  assert.equal((await b.open()).initial.pageId, 'p3');
});

test('Reading: corrupt or oversized progress file is never overwritten; local progress survives', async () => {
  const a = device();
  a.progress.configure(true, true);
  const host = await a.open();
  host.move(pos(10));
  await a.progress.flush();
  const [path] = a.files.keys();
  for (const data of ['{', '{"format":"other"}', 'x'.repeat(200000)]) {
    a.files.set(path, data);
    host.move(pos(data.length));
    await a.progress.flush();
    assert.equal(a.files.get(path), data);
    assert.equal((await a.open()).initial.pageIndex, data.length - 1);
  }
  assert.equal(a.stats().warnings, 1);
});

test('Reading: page changes during a slow write are serialized, zoom stays local', async () => {
  const a = device();
  a.progress.configure(true, true);
  const host = await a.open();
  let release!: () => void;
  const wait = new Promise<void>(r => { release = r; });
  const create = a.vault.create;
  a.vault.create = async (...args) => { await wait; await create(...args); };
  host.move(pos(5));
  void a.progress.flush();
  await new Promise(r => setTimeout(r, 10));
  host.move(pos(8));
  const done = a.progress.flush();
  release();
  await done;
  assert.equal(JSON.parse([...a.files.values()][0]).marks[0].pageId, 'p8');
  host.move({ ...pos(8), zoom: 4 });
  await a.progress.flush();
  assert.equal(a.stats().writes, 2);
  assert.equal((await a.open()).initial.zoom, 4);
});

test('Reading: a local quota failure never escapes into the editor commit path', async () => {
  const a = device();
  a.progress.configure(true, true);
  const host = await a.open();
  a.app.saveLocalStorage = () => { throw new Error('Storage quota exceeded'); };
  assert.doesNotThrow(() => host.move(pos(12)));
  assert.doesNotThrow(() => host.move(pos(13)));
  await a.progress.flush();
  assert.equal(a.stats().warnings, 1);
  assert.equal(a.files.size, 0);
});

test('Reading: retain only the latest 500 notes and drop unrelated files', async t => {
  let now = 1;
  t.mock.method(Date, 'now', () => ++now);
  const a = device();
  a.files.set('HandNote Sync/notes.json', 'not ours');
  a.progress.configure(true, true);
  for (let i = 0; i <= 500; i++) (await a.open(false, 'd' + i)).move(pos(i + 1));
  await a.progress.flush();
  assert.equal(a.files.get('HandNote Sync/notes.json'), 'not ours');
  const marks = JSON.parse([...a.files.values()][1]).marks;
  assert.equal(marks.length, 500);
  assert.equal(marks[0].docId, 'd500');
  assert.equal(marks[499].docId, 'd1');
});

test('Reading: timeout falls back locally and ignores a late remote result', async () => {
  const a = device(), b = device(a.files);
  a.progress.configure(true, true);
  b.progress.configure(true, true);
  (await a.open()).move(pos(4));
  await a.progress.flush();
  const read = b.vault.read;
  let release!: () => void;
  const wait = new Promise<void>(r => { release = r; });
  b.vault.read = async f => { await wait; return read(f); };
  const hooks = await b.progress.forNote(file, 'doc', false);
  release();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(hooks.loadPosition!(), null);
  assert.equal((await b.open()).initial.target.pageId, 'p4');
});
