import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conflictCopyPath, decideExternalChange, decideSave } from '../../src/storage/sync-guard';
import { serializeDocument } from '../../src/document/codec';
import { createDocument } from '../../src/document/model';
import { sanitizeEditorSettings, defaultEditorSettings } from '../../src/editor/settings';
import { sanitizePluginSettings } from '../../src/plugin/plugin-settings';
import { RecoveryStore, journalStrokeCount, restoreJournal, sameRecoveryContent, type JournalEntry } from '../../src/storage/recovery';
import type { DataAdapter } from 'obsidian';

test('save decision: write only over the revision we loaded', () => {
  const doc = createDocument();
  doc.revision = 5;
  const disk = serializeDocument(doc);
  assert.deepEqual(decideSave(disk, { docId: doc.id, revision: 5 }), { action: 'write' });
  // another device saved revision 6 meanwhile (arrived via Remotely Save)
  const other = serializeDocument({ ...doc, revision: 6, device: 'ipad' });
  const d = decideSave(other, { docId: doc.id, revision: 5 });
  assert.equal(d.action, 'conflict');
  // sync rolled the file back to an older revision: also never overwrite silently
  assert.equal(decideSave(serializeDocument({ ...doc, revision: 3 }), { docId: doc.id, revision: 5 }).action, 'conflict');
  // file replaced by a different note with the same name
  assert.equal(decideSave(serializeDocument(createDocument()), { docId: doc.id, revision: 5 }).action, 'conflict');
  // unreadable on-disk content
  assert.equal(decideSave('garbage', { docId: doc.id, revision: 5 }).action, 'conflict');
  // deleted
  assert.equal(decideSave(null, { docId: doc.id, revision: 5 }).action, 'missing');
  // empty new file
  assert.equal(decideSave('', { docId: doc.id, revision: 0 }).action, 'write');
});

test('a synchronized sibling can share the revision counter but differ in content', () => {
  const doc = createDocument();
  const text = serializeDocument(doc);
  const sibling = serializeDocument({ ...doc, device: 'tablet' });
  const expected = { docId: doc.id, text, lastWrittenRevision: doc.revision };
  assert.equal(decideSave(sibling, { ...expected, revision: doc.revision }).action, 'conflict');
  assert.equal(decideExternalChange(sibling, { ...expected, dirty: true }), 'keep-local-and-resolve-on-save');
  assert.equal(decideExternalChange(sibling, { ...expected, dirty: false }), 'preserve-and-reload');
  assert.equal(decideExternalChange(text, { ...expected, dirty: false }), 'ignore-own-write');
});

test('external change decision', () => {
  const doc = createDocument();
  doc.revision = 7;
  const own = serializeDocument(doc);
  assert.equal(decideExternalChange(own, { lastWrittenRevision: 7, docId: doc.id, dirty: false }), 'ignore-own-write');
  const theirs = serializeDocument({ ...doc, revision: 8 });
  assert.equal(decideExternalChange(theirs, { lastWrittenRevision: 7, docId: doc.id, dirty: false }), 'reload');
  assert.equal(decideExternalChange(theirs, { lastWrittenRevision: 7, docId: doc.id, dirty: true }), 'keep-local-and-resolve-on-save');
});

test('journal writes embed raw records, still read legacy entries, and clear after in-flight writes', async () => {
  const files = new Map<string, string>();
  const adapter = {
    exists: async (path: string) => files.has(path), mkdir: async (path: string) => files.set(path, ''),
    write: async (path: string, text: string) => files.set(path, text),
    read: async (path: string) => files.get(path), remove: async (path: string) => files.delete(path),
  } as unknown as DataAdapter;
  const store = new RecoveryStore(adapter, 'plugin'), doc = createDocument();
  const content = serializeDocument(doc);
  const entry: JournalEntry = { path: 'my "note".handnote', docId: 'doc', baseRevision: 1, savedAt: 1, content };
  const path = 'plugin/journal/doc.json';
  await store.writeJournal(entry);
  assert.deepEqual(JSON.parse(files.get(path)!).document, JSON.parse(content));
  assert.deepEqual(await store.readJournal('doc'), entry);
  files.set(path, JSON.stringify(entry));
  assert.deepEqual(await store.readJournal('doc'), entry);
  await Promise.all([store.writeJournal(entry), store.clearJournal('doc')]);
  assert.equal(await store.readJournal('doc'), null);
  await store.writeJournal(entry, () => false);
  assert.equal(await store.readJournal('doc'), null);
  assert.ok(sameRecoveryContent(content, serializeDocument({ ...doc, device: 'ipad', revision: 2 })));
  doc.pages[0].width += 1;
  assert.equal(sameRecoveryContent(content, serializeDocument(doc)), false);
  const newer = { ...entry, savedAt: 7, content: serializeDocument(doc) };
  await Promise.all([store.writeJournal(entry), store.clearJournal('doc'), store.writeJournal(newer)]);
  assert.deepEqual(await store.readJournal('doc'), newer);
});

test('conflict copy names are unique and keep the extension', () => {
  const date = new Date(2026, 9, 18, 15, 32);
  const taken = new Set(['Notes/视觉伺服 (conflict 2026-10-18 1532).handnote']);
  const p = conflictCopyPath('Notes/视觉伺服.handnote', date, (x) => taken.has(x));
  assert.equal(p, 'Notes/视觉伺服 (conflict 2026-10-18 1532 2).handnote');
  assert.equal(conflictCopyPath('a.handnote', date, () => false), 'a (conflict 2026-10-18 1532).handnote');
  assert.ok(!p.split('/').pop()!.startsWith('_'), 'never starts with "_" (Remotely Save would skip it)');
});

test('recovery keeps damaged, unrelated and future records out of writable notebooks', () => {
  const doc = createDocument(), text = serializeDocument(doc);
  assert.ok(restoreJournal(text, doc));
  assert.equal(restoreJournal(text, createDocument()), null);
  assert.equal(restoreJournal(text.replace('"version":1', '"version":999'), doc), null);
  assert.equal(restoreJournal(text.slice(0, -3), doc), null);
  assert.equal(journalStrokeCount(text), 0);
  assert.equal(journalStrokeCount(text.replace('"strokes":[\n', '"strokes":[\n{"id":"s1","tool":"ballpoint"},\n{"id":"s2","tool":"pencil"}\n')), 2);
});

test('settings are sanitized and defaults are complete', () => {
  const d = defaultEditorSettings();
  assert.deepEqual(sanitizeEditorSettings(undefined), d);
  const s = sanitizeEditorSettings({ tool: 'flamethrower', pens: { fountain: { color: 'red', params: { width: -3 } } }, eraserRadius: 1000 });
  assert.equal(s.tool, 'fountain');
  assert.equal(s.pens.fountain.color, d.pens.fountain.color);
  assert.ok(s.pens.fountain.params.width >= 0.1);
  assert.equal(s.eraserRadius, 60);
  const ps = sanitizePluginSettings({ embedMaxPages: -1, deviceId: 'dev-abc123' });
  assert.equal(ps.embedMaxPages, 3);
  assert.equal(ps.deviceId, 'dev-abc123');
  assert.ok(sanitizePluginSettings(null).deviceId.startsWith('dev-'));
});
