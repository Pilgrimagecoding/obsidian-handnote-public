import type { App, TFile } from 'obsidian';
import type { EditorHost, HandNoteEditor, ReadingPosition } from '../editor/handnote-editor';

// One small file per installation. A sync service can copy these in either order without two
// devices ever having to rewrite each other's bookmarks. Cameras and opt-in stay in local storage.
const FOLDER = 'HandNote Sync';
const MAX_BYTES = 192 * 1024;
const MAX_NOTES = 500;
const DEVICE = /^[0-9a-f]{32}$/;
const FILE = /^reading-[0-9a-f]{32}\.json$/;
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
interface Mark { docId: string; pageId: string; pageIndex: number; at: number }
type Saved = ReadingPosition & { docId?: string; at?: number };

export interface ReadingSession extends Pick<EditorHost, 'loadPosition' | 'savePosition'> {
  readonly docId: string;
  refresh(editor: Pick<HandNoteEditor, 'readingBusy' | 'followReadingPage'>, visible: () => boolean, unsaved?: () => boolean): void;
  cancel(): void;
}

export function isReadingFile(path: string): boolean {
  return path.startsWith(FOLDER + '/') && FILE.test(path.slice(FOLDER.length + 1));
}

function parse(text: string): Mark[] {
  if (text.length > MAX_BYTES) throw new Error('Oversize progress file');
  const data = JSON.parse(text) as { format?: string; marks?: Mark[] } | null;
  if (data?.format !== 'handnote-reading-1' || !Array.isArray(data.marks) || data.marks.length > MAX_NOTES) {
    throw new Error('Unknown progress format');
  }
  return data.marks.filter((m: Mark) => m && typeof m.docId === 'string' && ID.test(m.docId) &&
    typeof m.pageId === 'string' && ID.test(m.pageId) && Number.isSafeInteger(m.pageIndex) &&
    m.pageIndex >= 0 && Number.isSafeInteger(m.at) && m.at > 0 && m.at <= Date.now() + 60_000);
}

function merge(marks: Mark[], updates: Mark[]): string {
  const latest = new Map<string, Mark>();
  for (const m of [...marks, ...updates]) {
    if ((latest.get(m.docId)?.at ?? 0) <= m.at) latest.set(m.docId, m);
  }
  const sorted = [...latest.values()].sort((a, b) => b.at - a.at).slice(0, MAX_NOTES);
  return JSON.stringify({ format: 'handnote-reading-1', marks: sorted });
}

export class ReadingProgress {
  remember: boolean;
  sync: boolean;
  private epoch = 0;
  private pending = new Map<string, Mark>();
  private timer?: ReturnType<typeof setTimeout>;
  private writing = Promise.resolve();
  private warned = false;

  constructor(private readonly app: App, private readonly warn: () => void) {
    this.remember = app.loadLocalStorage('handnote:remember') !== false;
    this.sync = this.remember && app.loadLocalStorage('handnote:syncReading') === true;
  }

  configure(remember: boolean, sync: boolean): void {
    this.epoch++;
    this.remember = remember;
    this.sync = remember && sync;
    this.app.saveLocalStorage('handnote:remember', remember);
    this.app.saveLocalStorage('handnote:syncReading', this.sync);
    this.pending.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.warned = false;
  }

  private local(file: TFile, docId: string, board: boolean): Saved | null {
    try {
      const pos = this.app.loadLocalStorage('handnote:position:' + file.path) as Saved | null;
      if (pos && (!pos.docId || pos.docId === docId) && pos.board === board) return pos;
    } catch { /* keep using the shared page if local storage is unavailable */ }
    return null;
  }

  // A page already visible when sync is enabled may never cause a camera change. Publish only
  // this note's recorded page, with its original timestamp. Never promote a stale view to "now".
  shareSavedPage(file: TFile, docId: string): Promise<void> {
    if (!this.sync || !ID.test(docId)) return Promise.resolve();
    const pos = this.local(file, docId, false);
    if (pos?.docId !== docId || !pos.at || !Number.isSafeInteger(pos.at) || pos.at <= 0 || pos.at > Date.now() + 60_000 ||
        !Number.isSafeInteger(pos.pageIndex) || pos.pageIndex < 0 || typeof pos.pageId !== 'string' || !ID.test(pos.pageId)) {
      return Promise.resolve();
    }
    if (!this.pending.has(docId)) this.pending.set(docId, { docId, pageId: pos.pageId, pageIndex: pos.pageIndex, at: pos.at });
    return this.flush();
  }

  private deviceId(): string {
    const id: unknown = this.app.loadLocalStorage('handnote:readingDevice');
    return typeof id === 'string' && DEVICE.test(id) ? id : '';
  }

  private async newest(docId: string, remoteOnly: boolean): Promise<Mark | undefined> {
    const vault = this.app.vault;
    const own = remoteOnly ? 'reading-' + this.deviceId() + '.json' : '';
    const files = vault.getFolderByPath(FOLDER)?.children.filter(f => f.name !== own && FILE.test(f.name)).slice(0, 24) ?? [];
    const results = await Promise.all(files.map(async f => {
      try {
        const file = vault.getFileByPath(f.path);
        if (file && file.stat.size <= MAX_BYTES) return parse(await vault.read(file)).find(m => m.docId === docId);
      } catch { /* missing, not downloaded or malformed: still use other devices */ }
    }));
    return results.reduce((best, m) => m && (!best || m.at > best.at) ? m : best, remoteOnly ? undefined : this.pending.get(docId));
  }

  // undefined = checked and absent, null = skipped or timed out.
  private async snapshot(docId: string, live: boolean): Promise<Mark | undefined | null> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([this.newest(docId, live), new Promise<null>(resolve => {
        timeout = setTimeout(() => resolve(null), live ? 2500 : 300);
      })]);
    } catch { return null; }
    finally { clearTimeout(timeout); }
  }

  async forNote(file: TFile, docId: string, board: boolean): Promise<ReadingSession> {
    const epoch = this.epoch;
    const eligible = !board && ID.test(docId);
    const shared = this.sync && eligible ? await this.snapshot(docId, false) : null;
    let lastPage: string | undefined;
    let lastAt = 0;
    const remember = (pos: ReadingPosition, at: number) => {
      lastAt = at;
      // A storage error must never escape into the editor's commitPending().
      try { this.app.saveLocalStorage('handnote:position:' + file.path, { ...pos, docId, at }); }
      catch { this.warnOnce(); }
    };

    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      generation++;
      clearTimeout(timer);
    };
    return {
      docId,
      cancel,
      refresh: (editor, visible, unsaved) => {
        cancel();
        if (!this.sync || !eligible) return;
        const turn = generation, policy = this.epoch;
        const current = () => turn === generation && policy === this.epoch && this.sync && visible();
        // Coalesce create/rename/modify bursts. Wait for input to settle without reading files
        // on a timer during a stroke. Check again after the asynchronous read.
        const check = async () => {
          if (!current()) return;
          if (editor.readingBusy || unsaved?.()) { timer = setTimeout(check, 750); return; }
          const mark = await this.snapshot(docId, true);
          if (!current() || !mark || mark.at <= lastAt) return;
          if (editor.readingBusy || unsaved?.()) { timer = setTimeout(check, 750); return; }
          const pos = editor.followReadingPage(mark.pageId);
          if (!pos) return;
          lastPage = pos.pageId;
          // Local camera only. Echoing this with a new time would bounce between devices.
          remember(pos, mark.at);
        };
        timer = setTimeout(check, 250);
      },
      loadPosition: () => {
        if (!this.remember) return null;
        const local = this.local(file, docId, board);
        lastAt = local?.at ?? 0;
        // Also covers enabling sync from Settings without an active notebook. Never scan
        // local history or share other notes. A timeout is not evidence of a missing bookmark.
        if (shared === undefined && local && this.epoch === epoch) void this.shareSavedPage(file, docId);
        if (shared && this.sync && this.epoch === epoch && shared.at > lastAt) {
          lastAt = shared.at;
          lastPage = shared.pageId;
          if (local?.pageId !== shared.pageId) return { target: shared, local };
        }
        lastPage = local?.pageId;
        return local;
      },
      savePosition: (pos, at = Date.now()) => {
        if (!this.remember) return;
        remember(pos, at);
        if (!this.sync || pos.board || !ID.test(docId) || !ID.test(pos.pageId) || lastPage === pos.pageId) return;
        lastPage = pos.pageId;
        this.pending.set(docId, { docId, pageId: pos.pageId, pageIndex: pos.pageIndex, at });
        if (!this.timer) this.timer = setTimeout(() => void this.flush(), 1500);
      },
    };
  }

  private warnOnce(): void {
    if (this.warned) return;
    this.warned = true;
    this.warn();
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending.size) return this.writing;
    const epoch = this.epoch;
    const updates = [...this.pending.values()];
    this.pending.clear();
    this.writing = this.writing.then(async () => {
      if (epoch !== this.epoch) return;
      let device = this.deviceId();
      if (!device) {
        device = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
        this.app.saveLocalStorage('handnote:readingDevice', device);
      }
      const vault = this.app.vault;
      if (!vault.getFolderByPath(FOLDER)) await vault.createFolder(FOLDER);
      if (epoch !== this.epoch) return;
      const path = FOLDER + '/reading-' + device + '.json';
      const file = vault.getFileByPath(path);
      if (!file) await vault.create(path, merge([], updates));
      else {
        if (file.stat.size > MAX_BYTES) throw new Error('Oversize progress file');
        await vault.process(file, data => {
          if (epoch !== this.epoch || file.path !== path) throw new Error('Progress write cancelled');
          return merge(parse(data), updates);
        });
      }
    }).catch(() => {
      if (epoch === this.epoch) this.warnOnce();
    });
    return this.writing;
  }
}
