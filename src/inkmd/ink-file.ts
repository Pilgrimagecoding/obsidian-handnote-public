import { confirmChange, proposal } from '../plugin/live-change';
import { shaText, waitForInput, type Receive, type Outcome } from '../storage/local-append';
import { mergeRecords } from '../storage/merge-records';
import { openEditor, type LiveAccess } from '../storage/editor-claim';
import { Notice, TFile, type App } from 'obsidian';
import { NotebookStrokeCache, parseDocument, serializeDocument } from '../document/codec';
import { createDocument, defaultBackground, type HandNoteDocument } from '../document/model';
import { anchorText } from './anchor';
import { annotationPath, previousAnnotationPath, legacyAnnotationPath, parentFolder } from '../document/annotation-path';
import { conflictCopyPath, decideExternalChange, decideSave, SaveRace } from '../storage/sync-guard';
import { journalStrokeCount, restoreJournal, sameRecoveryContent, type RecoveryStore } from '../storage/recovery';
import { InkSaveTimers } from '../storage/ink-save-timers';
import { RecoveryModal, countStrokes, peekRevision } from '../plugin/view';
import { t } from '../ui/i18n';
import { ownsAnnotation, annotationHasInk } from './auto-open';

export type InkStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'readonly';

export interface InkFileHooks {
  liveAccess?: LiveAccess;
  live?:()=>{ signal:AbortSignal; changed:number; wait:number; host:HTMLElement;
    ready:()=>boolean; text:()=>string; adopt: (items:HandNoteDocument['pages'][number]['items'])=>void }|null;
  status(s: InkStatus): void;
  isWriting?(): boolean;
  /** Called right before the document is serialized (refresh anchors). */
  beforeSave(doc: HandNoteDocument): void;
  /** A newer version arrived (sync) and replaced the open one. */
  reloaded(doc: HandNoteDocument): void;
}

/**
 * The annotations of one Markdown note (Ink on Markdown, 0.12): a `.handnote` file in
 * the Markdown note's own folder (annotation-path.ts). Same safety as an open note (view.ts): the
 * on-disk revision is checked before each write, a version changed elsewhere is kept as a copy,
 * unsaved ink goes to the recovery journal, a damaged file is shown read-only and never written.
 * The Markdown file itself is never written.
 */
export class InkFileStore {
  doc: HandNoteDocument | null = null;
  path: string;
  readOnly = false;
  private existed = false;
  private releaseEditor?: () => Promise<void>;
  private baseText: string | null = null;
  private baseRevision = 0;
  private lastWrittenRevision = -1;
  private dirty = false;
  private changeSeq = 0;
  private readonly strokeCache = new NotebookStrokeCache();
  private readonly timers = new InkSaveTimers(
    () => this.hooks.isWriting?.() ?? false,
    idle => this.writeJournal(idle),
    idle => this.queueSave(idle),
  );
  private saving: Promise<void> = Promise.resolve();
  private backedUp = false;
  private observedRace = false;
  private disposed = false;
  private reviewing = false;

  constructor(
    private readonly app: App,
    private readonly recovery: RecoveryStore,
    private readonly deviceId: () => string,
    public mdPath: string,
    private readonly hooks: InkFileHooks,
  ) {
    const previous = previousAnnotationPath(mdPath);
    this.path = app.vault.getAbstractFileByPath(previous) && !app.vault.getAbstractFileByPath(annotationPath(mdPath))
      ? previous : annotationPath(mdPath);
  }

  /** Read the annotation file (or start an empty one; nothing is written before the first stroke). */
  async load(onlyWithInk = false): Promise<HandNoteDocument | null> {
    this.readOnly = false;
    this.dirty = false;
    await this.migrateLegacy();
    // Claim before reading, so even a dense annotation only needs one full read.
    let release: () => Promise<void>;
    try {
      const adapter = this.app.vault.adapter;
      if (onlyWithInk && !await adapter.exists(this.path)) return null;
      release = await openEditor(adapter, this.path,this.receive(this.path),this.hooks.liveAccess);
    } catch {
      if (!onlyWithInk) new Notice(t('mdInkUnreadable'), 8000);
      return null;
    }
    try {
      const doc = await this.loadClaimed(onlyWithInk);
      if (!doc || this.disposed) return null;
      this.releaseEditor = release;
      return doc;
    } finally {
      if (this.releaseEditor !== release) await release();
    }
  }

  private async loadClaimed(onlyWithInk: boolean): Promise<HandNoteDocument | null> {
    let disk: string | null;
    try { disk = await this.readDisk(); }
    catch (e) {
      this.readOnly = true;
      if (!onlyWithInk) new Notice(`${t('mdInkUnreadable')} (${(e as Error).message})`, 10000);
      return null;
    }
    this.existed = disk !== null;
    let doc: HandNoteDocument;
    if (disk === null || disk.trim() === '') {
      if (onlyWithInk) return null;
      doc = createDocument({ width: 700, height: 1000, background: defaultBackground('blank'), device: this.deviceId() });
    } else {
      try {
        const res = parseDocument(disk);
        doc = res.doc;
        // A coincidentally named ordinary note is never taken over as an annotation file.
        if (!ownsAnnotation(doc, this.mdPath, p => this.app.vault.getAbstractFileByPath(p) instanceof TFile)) {
          if (!onlyWithInk) new Notice(t('mdAnnotationCollision'), 10000);
          return null;
        }
        if (onlyWithInk && !annotationHasInk(doc)) return null;
        this.readOnly = res.readOnly;
        if (res.recovered) {
          this.readOnly = true;
          new Notice(t('mdInkDamaged'), 12000);
          await this.recovery.backup(res.doc.id + '-damaged', disk).catch(() => undefined);
        } else if (res.readOnly) new Notice(res.warnings.join('\n'), 8000);
      } catch (e) {
        if (!onlyWithInk) new Notice(`${t('mdInkUnreadable')} (${(e as Error).message})`, 10000);
        return null;
      }
      if (doc.pages.length !== 1 || doc.pages[0].board) {
        this.readOnly = true;
        doc.pages = doc.pages.slice(0, 1);
      }
    }
    this.baseText = disk;
    doc.annotates = this.mdPath;
    this.doc = doc;
    this.baseRevision = doc.revision;
    this.lastWrittenRevision = doc.revision;
    this.hooks.status(this.readOnly ? 'readonly' : 'saved');
    if (!this.readOnly) {
      this.reviewing=true;
      void this.checkJournal(doc,disk??'').then(open=>{if(!open)this.reviewing=false;});
    }
    return doc;
  }

  private receive(path:string):Receive {
    return async (r,valid,withdrawn,waiting,prepareReceipt)=>{
      const live=this.hooks.live?.(), doc=this.doc, base=this.baseText, md=this.mdPath, seq=this.changeSeq;
      const file=this.app.vault.getAbstractFileByPath(path);
      if(!live || !doc || !base || !(file instanceof TFile) || !r.markdown || r.packed ||
        r.scope!=='append' || r.newPage || r.pageId!==doc.pages[0].id ||
        !r.anchors || r.anchors.length!==r.items.length) return {outcome:'unsupported'};
      const signal=AbortSignal.any([live.signal,withdrawn]);
      if(!r.started || r.started<=live.changed) return {outcome:'policy_changed'};
      const ready=()=>!this.dirty && !this.reviewing && live.ready();
      const current=()=>!this.disposed && !this.readOnly && !this.observedRace && this.doc===doc &&
        this.baseText===base && seq===this.changeSeq && this.path===path && file.path===path && this.mdPath===md;
      if(!await waitForInput(Math.min(live.wait,r.expires-Date.now()),ready,signal))
        return {outcome:live.signal.aborted?'policy_changed':'busy'};
      if(!current() || await shaText(base)!==r.revision) return {outcome:'changed'};
      const page=doc.pages[0], plan=proposal(page,r);
      if(!plan) return {outcome:'unsupported'};
      const text=live.text();
      const lines=text.split('\n').map(anchorText);
      const unique=new Map<string,number>();
      lines.forEach((key,i)=>unique.set(key,unique.has(key)?0:i+1));
      const refs=new Map([...page.strokes,...page.items].map(o=>[o.id,o]));
      for(const [i,it] of plan.items.entries()) {
        const ref=refs.get(r.anchors[i]), original=ref?.anchor;
        // The native codec stores stroke anchors to centipixels. Item anchors are unrounded.
        const top=ref && 'samples' in ref && original ? Math.round(original.top*100)/100 : original?.top;
        if(!original || !original.text || it.anchor?.text!==original.text || it.anchor.line!==original.line ||
          it.anchor.top!==top || unique.get(original.text)!==original.line) return {outcome:'changed'};
      }
      const clean=()=>current() && ready() && !signal.aborted && Date.now()<r.expires && live.text()===text;
      const matches=async()=>{
        const disk=await this.app.vault.adapter.read(md);
        return await shaText(disk)===r.markdown && disk.replace(/\r\n?/g,'\n')===text && await valid() && clean();
      };
      if(!await matches()) return {outcome:'changed'};
      await waiting();
      const approved=await confirmChange(live.host,r,plan.items,1,signal);
      if(live.signal.aborted) return {outcome:'policy_changed'};
      if(Date.now()>=r.expires) return {outcome:'expired'};
      if(!approved) return {outcome:'rejected'};
      let result:Outcome={outcome:'changed'}, handedOff=false;
      const save=async()=>{
        if(!clean() || !await this.strokeCache.prepare(doc,clean)) return;
        const meta={revision:doc.revision+1,device:this.deviceId(),modified:Date.now()};
        const next={...doc,...meta,pages:[{...page,items:plan.after}]};
        const body=mergeRecords(serializeDocument(next,this.strokeCache),JSON.parse(base),doc,next);
        if(new TextEncoder().encode(body).length>33554432 || !await matches()) return;
        await prepareReceipt(await shaText(body));
        if(!await matches()) return;
        await this.app.vault.process(file,disk=>{
          if(disk!==base || !clean()) throw new SaveRace();
          handedOff=true;
          return body;
        });
        if(!current() || live.text()!==text) {
          if(this.doc===doc) this.observedRace=true;
          result={outcome:'unknown'};return;
        }
        Object.assign(doc,meta);
        this.baseRevision=this.lastWrittenRevision=doc.revision;
        this.baseText=body;
        this.changeSeq++;
        live.adopt(plan.after);
        result={outcome:'saved',confirmation:'user'};
      };
      this.saving=this.saving.then(save).catch(e=>{result={outcome:handedOff?'unknown':e instanceof SaveRace?'changed':'not_applied'};});
      await this.saving;
      return result;
    };
  }

  private async migrateLegacy(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const old = legacyAnnotationPath(this.mdPath);
    try {
        if (await adapter.exists(this.path)) return;
        const previous = previousAnnotationPath(this.mdPath);
        if (await adapter.exists(previous)) {
          this.path = previous;
          return;
        }
        if (!await adapter.exists(old)) return;
      const parsed = parseDocument(await adapter.read(old));
      if (parsed.doc.annotates !== this.mdPath || parsed.readOnly || parsed.recovered) {
        // Keep damaged/unknown legacy files available for read-only recovery in the old location.
        this.path = old;
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(old);
      if (file instanceof TFile) await this.app.vault.rename(file, this.path);
      else await adapter.rename(old, this.path);
    } catch (e) {
      // Another tab may have completed the same migration while this one was awaiting I/O.
      if (await adapter.exists(this.path) && !await adapter.exists(old)) return;
      console.warn('HandNote: annotation migration failed', e);
      this.path = old;
      new Notice(t('mdMigrationFailed'), 10000);
    }
  }

  markDirty(): void {
    if (this.readOnly || this.disposed) return;
    this.dirty = true;
    this.changeSeq++;
    this.hooks.status('dirty');
    this.timers.schedule();
  }

  get hasUnsavedChanges(): boolean { return this.dirty; }

  async flush(): Promise<void> {
    let seq: number;
    do {
      this.timers.cancel();
      seq = this.changeSeq;
      if (this.dirty) await this.queueSave();
      else await this.saving;
    } while (this.dirty && seq !== this.changeSeq);
  }

  async dispose(): Promise<void> {
    await this.flush();
    this.disposed = true;
    await this.releaseEditor?.();
    this.releaseEditor = undefined;
    this.timers.cancel();
  }

  /** The note was renamed / moved and the annotation file with it (by the plugin). */
  moved(mdPath: string, path: string): void {
    this.mdPath = mdPath;
    this.path = path;
    void openEditor(this.app.vault.adapter, path,this.receive(path),this.hooks.liveAccess).then(async release => {
      if (this.disposed || this.path !== path) return release();
      const old = this.releaseEditor;
      this.releaseEditor = release;
      await old?.();
    }).catch(() => { this.observedRace = true; });
    if (this.doc) this.doc.annotates = mdPath;
  }

  private queueSave(idle: () => boolean = () => true): Promise<void> {
    this.saving = this.saving.then(() => this.saveNow(idle)).catch(async (e) => {
      console.error('HandNote: saving annotations failed', e);
      this.hooks.status('error');
      new Notice(`${t('mdSaveFailed')} (${(e as Error).message})`, 10000);
      await this.writeJournal(idle);
    });
    return this.saving;
  }

  private async saveNow(idle: () => boolean, retry = false): Promise<void> {
    const doc = this.doc;
    if (!doc || this.readOnly || !this.dirty || !idle()) return;
    const path = this.path;
    const seqAtStart = this.changeSeq;
    const disk = await this.readDisk();
    if (!idle()) return;
    if (path !== this.path) return this.saveNow(idle);
    if (disk !== null && !disk.trim() && this.baseText?.trim()) throw new Error('Incomplete sync. Reopen after sync.');
    if (disk !== null && disk.trim() !== '') {
      const decision = decideSave(disk, { docId: doc.id, revision: this.baseRevision, text: this.baseText });
      if (decision.action === 'conflict' || this.observedRace) await this.preserveConflict(disk, decision.action === 'conflict' ? decision.reason : 'file changed while saving');
      if (!this.backedUp && decision.action === 'write') {
        await this.recovery.backup(doc.id, disk).catch(() => undefined);
        this.backedUp = true;
      }
    } else if (disk === null && this.existed) {
      // removed elsewhere (sync, file explorer): written again rather than losing the open ink
      new Notice(t('mdInkRecreated'), 8000);
    }
    if (!idle()) return;
    this.hooks.beforeSave(doc);
    if (!await this.strokeCache.prepare(doc, idle) || !idle()) return;
    if (path !== this.path) return this.saveNow(idle);
    this.hooks.status('saving');
    const newRev = Math.max(this.baseRevision, peekRevision(disk)) + 1;
    const metadata = { revision: newRev, modified: Date.now(), device: this.deviceId(), annotates: this.mdPath };
    const text = serializeDocument({ ...doc, ...metadata }, this.strokeCache);
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      try {
        await this.app.vault.process(f, current => {
          if (current !== disk) throw new SaveRace();
          return text;
        });
      } catch (e) {
        if (e instanceof SaveRace) {
          this.observedRace = true;
          if (!retry) return this.saveNow(idle, true);
        }
        throw e;
      }
    } else {
      await this.ensureFolder(parentFolder(path));
      if (path !== this.path) return this.saveNow(idle);
      await this.app.vault.create(path, text);
    }
    Object.assign(doc, metadata);
    this.observedRace = false;
    this.existed = true;
    this.baseText = text;
    this.baseRevision = newRev;
    this.lastWrittenRevision = newRev;
    if (this.changeSeq === seqAtStart) {
      this.dirty = false;
      this.hooks.status('saved');
      await this.recovery.clearJournal(doc.id).catch(() => undefined);
    } else {
      this.hooks.status('dirty');
    }
  }

  private async ensureFolder(folder: string): Promise<void> {
    if (!folder) return;
    let cur = '';
    for (const part of folder.split('/')) {
      cur = cur ? `${cur}/${part}` : part;
      if (await this.app.vault.adapter.exists(cur)) continue;
      try {
        await this.app.vault.createFolder(cur);
      } catch (e) {
        if (!(await this.app.vault.adapter.exists(cur))) throw e;
      }
    }
  }

  private async readDisk(): Promise<string | null> {
    if (!(await this.app.vault.adapter.exists(this.path))) return null;
    return this.app.vault.adapter.read(this.path);
  }

  private async preserveConflict(content: string, reason: string): Promise<void> {
    const copy = conflictCopyPath(this.path, new Date(), (p) => this.app.vault.getAbstractFileByPath(p) !== null);
    await this.app.vault.create(copy, content);
    new Notice(`HandNote: ${t('mdInkConflict')} (${reason}) → "${copy.split('/').pop()}"`, 15000);
  }

  private async writeJournal(idle: () => boolean = () => true): Promise<void> {
    const doc = this.doc;
    if (!doc || !this.dirty || !idle()) return;
    try {
      this.hooks.beforeSave(doc);
      if (!await this.strokeCache.prepare(doc, idle) || !idle() || !this.dirty || this.doc !== doc) return;
      await this.recovery.writeJournal({ path: this.path, docId: doc.id, baseRevision: this.baseRevision, savedAt: Date.now(), content: serializeDocument(doc, this.strokeCache) }, idle);
    } catch (e) {
      console.warn('HandNote journal write failed', e);
    }
  }

  private async checkJournal(doc: HandNoteDocument, disk: string): Promise<true|void> {
    const seq = this.changeSeq;
    const j = await this.recovery.readJournal(doc.id);
    if (!j || this.disposed || this.doc !== doc || this.changeSeq !== seq) return;
    if (sameRecoveryContent(disk, j.content)) {
      await this.recovery.clearJournal(doc.id);
      return;
    }
    new RecoveryModal(this.app, new Date(j.savedAt).toLocaleString(), journalStrokeCount(j.content), countStrokes(doc), (restore) => {
      this.reviewing=false;
      if (this.disposed || this.doc !== doc || this.changeSeq !== seq) return;
      if (restore) {
        const jdoc = restoreJournal(j.content, doc);
        if (!jdoc) {
          new Notice(t('journalRestoreFailed'), 10000);
          return;
        }
        jdoc.revision = doc.revision;
        jdoc.annotates = doc.annotates;
        this.baseRevision = j.baseRevision;
        this.doc = jdoc;
        this.hooks.reloaded(jdoc);
        this.markDirty();
      } else {
        void this.recovery.clearJournal(doc.id).catch(() => undefined);
      }
    }).open();
    return true;
  }

  /** The annotation file changed on disk (sync from another device). */
  async externalChange(): Promise<void> {
    const doc = this.doc;
    if (!doc || this.disposed) return;
    await this.saving;
    let disk: string | null;
    try { disk = await this.readDisk(); } catch (e) {
      console.warn('HandNote: annotation change could not be read', e);
      return;
    }
    if (this.disposed || this.doc !== doc || disk === null || disk.trim() === '') return;
    if (!this.existed && doc.pages[0]?.strokes.length) return; // the next save keeps the arrived one as a copy
    const d = decideExternalChange(disk, { lastWrittenRevision: this.lastWrittenRevision, docId: doc.id, dirty: this.dirty || !!this.hooks.isWriting?.(), text: this.baseText });
    if (d === 'ignore-own-write') return;
    if (this.hooks.isWriting?.()) { this.observedRace = true; return; }
    if (d === 'keep-local-and-resolve-on-save') return;
    try {
      const res = parseDocument(disk);
      if (res.recovered || res.doc.pages.length !== 1 || res.doc.pages[0].board) return;
      if (d === 'preserve-and-reload' && this.baseText) {
        await this.preserveConflict(this.baseText, 'conflicting revision from sync');
        if (this.disposed || this.doc !== doc || this.dirty || this.hooks.isWriting?.()) return;
      }
      res.doc.annotates = this.mdPath;
      this.doc = res.doc;
      this.existed = true;
      this.baseRevision = res.doc.revision;
      this.lastWrittenRevision = res.doc.revision;
      this.baseText = disk;
      this.dirty = false;
      this.hooks.reloaded(res.doc);
      this.hooks.status(this.readOnly ? 'readonly' : 'saved');
      new Notice(t('mdInkReloaded'), 4000);
    } catch (e) {
      console.warn('HandNote: arrived annotations could not be read; keeping the open version', e);
    }
  }
}
