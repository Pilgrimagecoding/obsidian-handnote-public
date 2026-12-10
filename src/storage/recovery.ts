import type { DataAdapter } from 'obsidian';
import type { HandNoteDocument } from '../document/model';
import { parseDocument } from '../document/codec';

/**
 * Device-local safety net, stored inside the plugin folder (.obsidian/plugins/handnote/).
 *
 * With Remotely Save's syncConfigDir = false, nothing here is synced, so:
 *  - journal/  : the latest unsaved document state per note, written a moment after each change.
 *                Survives an Obsidian crash or iPadOS killing the app before the debounced save.
 *  - backups/  : the on-disk version of a note just before HandNote first overwrites it in a
 *                session (rolling window per note). Protects against a bad save or sync mishap.
 */
export interface JournalEntry {
  path: string;
  docId: string;
  /** Revision of the on-disk file this unsaved state was based on. */
  baseRevision: number;
  savedAt: number;
  content: string;
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
}

/** Common crash-after-save case. Compare the stored stroke data in bounded pieces before
 * allocating a second decoded document. Accept only the canonical, line-based header. */
export function sameRecoveryContent(disk: string, journal: string): boolean {
  const a = disk.indexOf('\n'), b = journal.indexOf('\n');
  if (a < 0 || b < 0 || disk.length - a !== journal.length - b) return false;
  try {
    const header = (line: string) => {
      const { modified, revision, device, ...rest } = JSON.parse(line.slice(0, -1) + '}');
      return JSON.stringify(rest);
    };
    if (header(disk.slice(0, a)) !== header(journal.slice(0, b))) return false;
  } catch { return false; }
  for (let from = 0; from < disk.length - a; from += 65536) {
    if (disk.slice(a + from, a + from + 65536) !== journal.slice(b + from, b + from + 65536)) return false;
  }
  return true;
}

/** The recovery prompt needs a count, not a second live copy of every point. Parse the
 * recovery document only if the user chooses to restore it. */
export function journalStrokeCount(text: string): number | '—' {
  if (!text.startsWith('{"format":"obsidian-handnote",') || !text.includes('\n"pages":[')) return '—';
  const strokes = /^\{"id":"(?:[^"\\\r\n]|\\.)*","tool":/gm;
  let count = 0;
  while (strokes.test(text)) count++;
  return count;
}

export function restoreJournal(content: string, expected: HandNoteDocument): HandNoteDocument | null {
  try {
    const { doc, recovered, readOnly } = parseDocument(content);
    if (readOnly || recovered || doc.id !== expected.id || !!doc.annotates !== !!expected.annotates) return null;
    if (expected.annotates && (doc.pages.length !== 1 || doc.pages[0].board)) return null;
    return doc;
  } catch { return null; }
}

export class RecoveryStore {
  private readonly pending = new Map<string, Promise<void>>();
  constructor(
    private readonly adapter: DataAdapter,
    private readonly dir: string,
    private readonly keepBackups = 5,
  ) {}

  private async ensure(sub: string): Promise<string> {
    const p = `${this.dir}/${sub}`;
    for (const folder of [this.dir, p]) if (!(await this.adapter.exists(folder))) {
      try { await this.adapter.mkdir(folder); } catch (error) {
        if (!(await this.adapter.exists(folder))) throw error;
      }
    }
    return p;
  }

  private async ordered(docId: string, task: () => Promise<void>): Promise<void> {
    const key = safeName(docId);
    const next = (this.pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
    this.pending.set(key, next);
    try { await next; } finally { if (this.pending.get(key) === next) this.pending.delete(key); }
  }

  writeJournal(entry: JournalEntry, idle: () => boolean = () => true): Promise<void> {
    return this.ordered(entry.docId, async () => {
      const d = await this.ensure('journal');
      if (!idle()) return;
      // The payload is already valid JSON. Write it directly to avoid escaping the whole
      // notebook into a second multi-megabyte string on the WebView thread.
      const { content, ...metadata } = entry;
      const header = JSON.stringify(metadata).slice(0, -1) + ',"document":\n';
      await this.adapter.write(`${d}/${safeName(entry.docId)}.json`, header + content + '}');
    });
  }

  async readJournal(docId: string): Promise<JournalEntry | null> {
    const p = `${this.dir}/journal/${safeName(docId)}.json`;
    try {
      await this.pending.get(safeName(docId))?.catch(() => undefined);
      if (!(await this.adapter.exists(p))) return null;
      const text = await this.adapter.read(p);
      const firstLine = text.indexOf('\n');
      const marker = ',"document":';
      if (firstLine >= 0 && text.slice(firstLine - marker.length, firstLine) === marker && text.endsWith('}')) {
        const meta = JSON.parse(text.slice(0, firstLine - marker.length) + '}') as Omit<JournalEntry, 'content'>;
        return { ...meta, content: text.slice(firstLine + 1, -1) };
      }
      // Journals from earlier releases store the notebook in a quoted string.
      const e = JSON.parse(text) as JournalEntry;
      return e && typeof e.content === 'string' ? e : null;
    } catch {
      return null;
    }
  }

  async clearJournal(docId: string): Promise<void> {
    const p = `${this.dir}/journal/${safeName(docId)}.json`;
    await this.ordered(docId, async () => {
      if (await this.adapter.exists(p)) await this.adapter.remove(p);
    }).catch(() => undefined);
  }

  async backup(docId: string, content: string): Promise<void> {
    if (!content.trim()) return;
    const d = await this.ensure('backups');
    const sub = `${d}/${safeName(docId)}`;
    if (!(await this.adapter.exists(sub))) await this.adapter.mkdir(sub);
    await this.adapter.write(`${sub}/${Date.now()}.handnote`, content);
    try {
      const list = await this.adapter.list(sub);
      const files = list.files.filter((f) => f.endsWith('.handnote')).sort();
      while (files.length > this.keepBackups) {
        const f = files.shift() as string;
        await this.adapter.remove(f);
      }
    } catch {
      /* pruning is best effort */
    }
  }
}
