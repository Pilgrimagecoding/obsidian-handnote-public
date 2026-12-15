import { lifetime, shaText, waitForInput, type Outcome, type Confirmation, type Receive } from '../storage/local-append';
import { mergeRecords } from '../storage/merge-records';
import { confirmChange, proposal } from './live-change';
import { openEditor } from '../storage/editor-claim';
import { notePackages, bindPackageSources } from '../storage/note-package';
import { FileView, Modal, Notice, Platform, TFile, setIcon, type WorkspaceLeaf } from 'obsidian';
import { imageMime } from './mime';
import { isBoard } from '../document/board';
import { HandNoteEditor } from '../editor/handnote-editor';
import type { ReadingSession } from '../storage/reading-progress';
import { NotebookStrokeCache, parseDocument, serializeDocument } from '../document/codec';
import { createDocument, createPage, defaultBackground, newId, paperById, type HandNoteDocument } from '../document/model';
import { conflictCopyPath, decideExternalChange, decideSave, SaveRace } from '../storage/sync-guard';
import { InkSaveTimers } from '../storage/ink-save-timers';
import { journalStrokeCount, restoreJournal, sameRecoveryContent } from '../storage/recovery';
import type HandNotePlugin from './main';
import { registerSources } from '../rendering/doc-layer';
import { t, tf, currentLanguage } from '../ui/i18n';
import { documentMenuActions } from '../ui/document-actions';
import { pickNoteLink } from './links';

export const VIEW_TYPE = 'handnote-view';
export const EXTENSION = 'handnote';

/**
 * Editor view for .handnote files.
 *
 * Extends FileView (not TextFileView) so that every write goes through saveNow(), which checks the
 * on-disk revision first and never silently overwrites a version that arrived via sync.
 */
export class HandNoteView extends FileView {
  editor: HandNoteEditor | null = null;
  private doc: HandNoteDocument | null = null;
  private readonly strokeCache = new NotebookStrokeCache();
  private releaseEditor?: () => Promise<void>;
  private baseText: string | null = null;
  private baseRevision = 0;
  private lastWrittenRevision = -1;
  private dirty = false;
  private changeSeq = 0;
  private readOnly = false;
  private readonly timers = new InkSaveTimers(
    () => this.editor?.isWriting ?? false,
    idle => this.writeJournal(idle),
    idle => this.queueSave(idle),
  );
  private saving: Promise<void> = Promise.resolve();
  private backedUp = false;
  private observedRace = false;
  private loadToken = 0;
  private readingSession?: ReadingSession;
  /** opened from a damaged file: read-only, the user saves the recovered strokes as a copy */
  private recovered = false;
  private reviewingRecovery = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: HandNotePlugin,
  ) {
    super(leaf);
    this.allowNoFile = false;
    this.navigation = true;
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getIcon(): string {
    return 'pen-tool';
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : 'HandNote';
  }

  canAcceptExtension(extension: string): boolean {
    return extension === EXTENSION;
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('handnote-view-content');
    this.scope?.register(['Mod'], 'z', () => {
      this.editor?.undo();
      return false;
    });
    this.scope?.register(['Mod', 'Shift'], 'z', () => {
      this.editor?.redo();
      return false;
    });
    this.registerEvent(
      this.app.vault.on('rename', (f) => {
        if (this.file && f === this.file) {
          this.appendGrant = undefined;
          const token = this.loadToken;
          void openEditor(this.app.vault.adapter, f.path, this.offerAppend(token,f.path),this.plugin.liveAccess).then(async release => {
            if (token !== this.loadToken) return release();
            const old = this.releaseEditor;
            this.releaseEditor = release;
            await old?.();
          }).catch(() => { this.observedRace = true; });
        }
      }),
    );
    this.registerEvent(
      this.app.vault.on('modify', (f) => {
        if (this.file && f.path === this.file.path) void this.onExternalModify();
      }),
    );
  }

  async onClose(): Promise<void> {
    this.loadToken++;
    await this.flush();
    await this.releaseEditor?.();
    this.releaseEditor = undefined;
    this.destroyEditor();
  }

  async onLoadFile(file: TFile): Promise<void> {
    const token = ++this.loadToken;
    this.destroyEditor();
    this.contentEl.empty();
    let text: string;
    try {
      await this.releaseEditor?.();
      const release = await openEditor(this.app.vault.adapter, file.path, this.offerAppend(token,file.path),this.plugin.liveAccess);
      if (token !== this.loadToken) return release();
      this.releaseEditor = release;
      const packages = notePackages(this.app);
      packages.invalidate(file.path);
      text = await packages.read(file.path);
      this.baseText = text;
    }
    catch (e) {
      if (token !== this.loadToken) return;
      this.readOnly = true;
      this.contentEl.createDiv({ cls: 'hn-error', text: tf('openFailedNotice', { error: (e as Error).message }) });
      return;
    }
    if (token !== this.loadToken) return;
    let doc: HandNoteDocument;
    this.readOnly = false;
    this.recovered = false;
    this.backedUp = false;
    this.observedRace = false;
    if (text.trim() === '') {
      doc = this.newDocument();
    } else {
      try {
        const res = parseDocument(text);
        doc = res.doc;
        this.readOnly = res.readOnly;
        if (res.recovered) {
          // never overwrite a damaged file with what could be salvaged from it: the note opens
          // read-only and the recovered strokes can be saved as a separate copy
          this.readOnly = true;
          this.recovered = true;
          new Notice(tf('recoveredNotice', { name: file.basename, count: countStrokes(res.doc) }), 12000);
          await this.plugin.recovery.backup(res.doc.id + '-damaged', text).catch(() => undefined);
        } else if (res.warnings.length) {
          console.warn('HandNote load warnings', file.path, res.warnings);
        }
        if (res.readOnly) new Notice(res.warnings.join('\n'), 8000);
      } catch (e) {
        this.contentEl.createDiv({ cls: 'hn-error', text: tf('openFailedNotice', { error: (e as Error).message }) });
        this.readOnly = true;
        return;
      }
    }
    if (doc.annotates && this.app.vault.getAbstractFileByPath(doc.annotates) instanceof TFile) {
      // A Markdown sidecar opens the original Markdown with its annotation layer. It must
      // never mount a second, independent canvas writer for the same ink file.
      const path = doc.annotates;
      window.setTimeout(() => { if (token === this.loadToken) void this.plugin.mdInk?.openAnnotations(path, this.leaf); }, 0);
      return;
    }
    const positions = await this.plugin.reading.forNote(file, doc.id, isBoard(doc));
    if (token !== this.loadToken) return;
    bindPackageSources(doc, file.path);
    this.plugin.links?.opened(file, doc);
    this.doc = doc;
    this.baseRevision = doc.revision;
    this.lastWrittenRevision = doc.revision;
    this.dirty = false;
    this.reviewingRecovery = true;
    this.mountEditor(doc, positions);
    const pending = await this.checkJournal(doc, text);
    if (token === this.loadToken && !pending) {
      this.reviewingRecovery = false;
      this.refreshReading();
    }
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    this.loadToken++;
    await this.flush();
    await this.releaseEditor?.();
    this.releaseEditor = undefined;
    this.destroyEditor();
    this.doc = null;
  }

  private newDocument(): HandNoteDocument {
    const s = this.plugin.settings.editor;
    const paper = paperById(s.newPagePaper);
    return createDocument({
      width: paper.width,
      height: paper.height,
      background: defaultBackground(s.newPageBackground, s.newPaperTone),
      device: this.plugin.settings.deviceId,
    });
  }

  refreshReading(): void {
    const editor = this.editor, token = this.loadToken;
    if (!editor || !this.readingSession) return;
    this.readingSession.refresh(editor, () => token === this.loadToken && this.editor === editor &&
      this.readingSession?.docId === this.doc?.id && !this.readOnly && !editor.isBoard &&
      !this.reviewingRecovery && !this.observedRace && !this.contentEl.ownerDocument.hidden &&
      this.contentEl.isConnected && editor.viewRect.w > 0, () => this.dirty);
  }

  private mountEditor(doc: HandNoteDocument, positions: ReadingSession): void {
    this.readingSession = positions;
    this.plugin.handFont?.attach(this.contentEl.ownerDocument);
    this.editor = new HandNoteEditor(this.contentEl, doc, this.plugin.settings.editor, {
      isMobileApp: Platform.isMobileApp,
      useOpeningStrips: Platform.isDesktopApp || Platform.isAndroidApp,
      loadPosition: positions.loadPosition,
      savePosition: positions.savePosition,
      notify: (msg) => new Notice(msg, 4000),
      onChange: () => this.markDirty(),
      onSettingsChange: (s) => {
        this.plugin.settings.editor = s;
        this.plugin.queueSaveSettings();
        this.plugin.broadcastSettings(this);
      },
      setIcon: (el, icon) => setIcon(el, icon),
      saveImage: (data, mime, name) => this.saveImage(data, mime, name),
      ai: this.plugin.aiBridge(),
      recognizer: this.plugin.recognizerBridge(),
      openAISettings: () => this.plugin.openSettings(),
      exportPage: (i, kind) => void this.plugin.exportPage(this, kind, i),
      exportView: () => void this.plugin.exportView(this),
      openLink: (linktext) => void this.app.workspace.openLinkText(linktext, this.file?.path ?? '', false),
      pickLink: () => pickNoteLink(this.app, this.file?.path ?? ''),
      imageBlob: async (src) => {
        const f = this.app.vault.getAbstractFileByPath(src);
        if (!(f instanceof TFile)) return null;
        return new Blob([await this.app.vault.readBinary(f)], { type: imageMime(f.extension) });
      },
      menuActions: documentMenuActions((action, scope) => {
        if (action === 'png' || action === 'svg' || action === 'pdf') this.plugin.exportDocument(this, action, scope);
        else if (action === 'import') this.plugin.importer.open(this);
        else {
          const snap = this.editor?.perf.snapshot();
          void navigator.clipboard.writeText('```json\n' + JSON.stringify(snap, null, 2) + '\n```\n')
            .then(() => new Notice(t('performanceCopied')))
            .catch(() => new Notice(t('clipboardUnavailable')));
        }
      }),
    });
    this.editor.setReadOnly(this.readOnly);
    this.editor.setStatus(this.readOnly ? 'readonly' : 'saved');
    if (doc.sources) void this.plugin.importer?.checkSources(this);
    if (this.recovered) this.showRecoveredBanner();
  }

  private showRecoveredBanner(): void {
    const bar = this.contentEl.createDiv({ cls: 'hn-recovered-banner' });
    bar.createSpan({ text: t('This file is damaged. It is shown read-only with the strokes that could be recovered; the file itself is not changed.') });
    const btn = bar.createEl('button', { text: t('Save recovered copy'), cls: 'mod-cta' });
    btn.addEventListener('click', () => void this.saveRecoveredCopy());
  }

  /** Write the recovered strokes to a new note next to the damaged one and open it. */
  async saveRecoveredCopy(): Promise<string | null> {
    const file = this.file;
    const doc = this.doc;
    if (!file || !doc || !this.recovered) return null;
    const path = conflictCopyPath(file.path, new Date(), (p) => this.app.vault.getAbstractFileByPath(p) !== null, 'recovered');
    const copy: HandNoteDocument = { ...doc, sources: structuredClone(doc.sources), id: newId('d'), revision: 0, modified: Date.now(), device: this.plugin.settings.deviceId };
    let created: TFile;
    if (await notePackages(this.app).isPacked(file.path)) {
      for (const source of Object.values(copy.sources ?? {})) if (source.containerId === doc.id) source.containerId = copy.id;
      await notePackages(this.app).copy(file.path, path, serializeDocument(copy));
      created = this.app.vault.getAbstractFileByPath(path) as TFile;
    } else created = await this.app.vault.create(path, serializeDocument(copy));
    new Notice(tf('recoveredSavedNotice', { name: created.basename }), 8000);
    await this.leaf.openFile(created);
    return path;
  }

  /** Store an inserted image as a vault attachment (Obsidian's attachment folder setting). */
  private async saveImage(data: ArrayBuffer, mime: string, name: string): Promise<string> {
    const extFromMime = mime.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') || 'png';
    const m = /\.([a-z0-9]+)$/i.exec(name);
    const ext = (m ? m[1] : extFromMime).toLowerCase();
    const d = new Date();
    const p = (n: number) => (n < 10 ? '0' + n : String(n));
    const base = `${this.file?.basename ?? 'HandNote'} image ${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
    const path = await this.app.fileManager.getAvailablePathForAttachment(base, this.file?.path);
    const f = await this.app.vault.createBinary(path, data);
    return f.path;
  }

  private destroyEditor(): void {
    this.readingSession?.cancel();
    this.readingSession = undefined;
    this.appendGrant = undefined;
    this.appendNotice = undefined;
    this.timers.cancel();
    this.editor?.destroy();
    this.editor = null;
  }

  getDocument(): HandNoteDocument | null {
    return this.doc;
  }

  // ---------------------------------------------------------------------------------------------
  // Saving
  // ---------------------------------------------------------------------------------------------

  /** A source reference of the note changed (file renamed / found again): save the new path. */
  sourcesChanged(): void {
    const d = this.doc;
    if (d?.sources) registerSources(d.sources);
    this.editor?.requestRedraw();
    this.markDirty();
  }

  private markDirty(): void {
    if (this.readOnly) return;
    this.dirty = true;
    this.changeSeq++;
    this.editor?.setStatus('dirty');
    this.timers.schedule();
  }

  /** Commit the in-progress stroke and write immediately if there are unsaved changes. */
  async flush(forImport = false): Promise<void> {
    let seq: number;
    do {
      this.editor?.commitPending();
      void this.plugin.reading.flush();
      this.timers.cancel();
      seq = this.changeSeq;
      if (this.dirty) await this.queueSave(undefined, forImport);
      else await this.saving;
    } while (this.dirty && seq !== this.changeSeq);
    if (forImport && (this.dirty || this.readOnly || !this.doc || !this.file)) throw new Error(t('importUnsaved'));
  }

  private queueSave(idle: () => boolean = () => true, forImport = false): Promise<void> {
    const pending = this.saving.then(() => this.saveNow(idle, false, forImport));
    this.saving = pending.catch(async (e) => {
      console.error('HandNote save failed', e);
      this.editor?.setStatus('error');
      if (!forImport) new Notice(tf('saveFailedNotice', { error: (e as Error).message }), 10000);
      await this.writeJournal(idle);
    });
    // Keep recovery in the save queue, but let the importer report the actual
    // failure instead of acknowledging an insertion whose pages weren't saved.
    return forImport ? pending : this.saving;
  }

  private async saveNow(idle: () => boolean, retry = false, forImport = false): Promise<void> {
    const file = this.file;
    const doc = this.doc;
    if (!file || !doc || this.readOnly || !this.dirty || !idle()) return;
    const seqAtStart = this.changeSeq;

    const disk = await this.readDisk(file);
    if (!idle()) return;
    const decision = decideSave(disk, { docId: doc.id, revision: this.baseRevision, text: this.baseText });
    if (disk !== null && !disk.trim() && this.baseText?.trim()) throw new Error('Incomplete sync. Reopen after sync.');
    if (decision.action === 'missing') {
      this.editor?.setStatus('error');
      new Notice(t('fileGoneNotice'), 10000);
      await this.writeJournal(idle);
      return;
    }
    if ((decision.action === 'conflict' || this.observedRace) && disk !== null) {
      await this.preserveConflict(file, disk, decision.action === 'conflict' ? decision.reason : 'file changed while saving');
    }
    if (!idle()) return;
    if (!this.backedUp && disk && decision.action === 'write') {
      await this.plugin.recovery.backup(doc.id, disk).catch(() => undefined);
      this.backedUp = true;
    }

    const packages = notePackages(this.app);
    const packed = await packages.isPacked(file.path);
    if (!await this.strokeCache.prepare(doc, idle) || !idle()) return;
    this.editor?.setStatus('saving');
    const newRev = Math.max(this.baseRevision, peekRevision(disk)) + 1;
    const metadata = { revision: newRev, modified: Date.now(), device: this.plugin.settings.deviceId };
    const text = serializeDocument({ ...doc, ...metadata }, this.strokeCache);
    // In particular, an edit followed by undo should not append another whole checkpoint.
    const unchanged = packed && decision.action === 'write' && !this.observedRace && disk !== null && sameRecoveryContent(disk, text);
    if (!unchanged) {
      try {
        if (packed) packages.invalidate(file.path);
        if (packed) await packages.write(file.path, text, disk ?? '', () => this.editor?.isWriting ?? false, forImport);
        else await packages.writePlain(file, text, current => { if (current !== disk) throw new SaveRace(); });
      } catch (e) {
        if (e instanceof SaveRace) {
          this.observedRace = true;
          packages.invalidate(file.path);
          if (!retry) return this.saveNow(idle, true, forImport);
        }
        throw e;
      }
      Object.assign(doc, metadata);
      this.baseText = text;
      this.baseRevision = this.lastWrittenRevision = newRev;
      this.observedRace = false;
    }
    if (this.changeSeq === seqAtStart) {
      this.plugin.links?.opened(file, doc);
      this.dirty = false;
      this.editor?.setStatus('saved');
      await this.plugin.recovery.clearJournal(doc.id).catch(() => undefined);
    } else {
      this.editor?.setStatus('dirty');
    }
  }

  private async readDisk(file: TFile): Promise<string | null> {
    if (!(await this.app.vault.adapter.exists(file.path))) return null;
    return notePackages(this.app).read(file.path);
  }

  private async preserveConflict(file: TFile, content: string, reason: string): Promise<void> {
    const path = conflictCopyPath(file.path, new Date(), (p) => this.app.vault.getAbstractFileByPath(p) !== null);
    if (await notePackages(this.app).isPacked(file.path)) await notePackages(this.app).copy(file.path, path, content);
    else await this.app.vault.create(path, content);
    new Notice(tf('conflictNotice', { name: file.basename, reason, path: path.split('/').pop() ?? path }), 15000);
  }

  private async writeJournal(idle: () => boolean = () => true): Promise<void> {
    const doc = this.doc;
    const file = this.file;
    if (!doc || !file || !this.dirty) return;
    try {
      if (!await this.strokeCache.prepare(doc, idle) || !idle() || this.doc !== doc || this.file !== file || !this.dirty) return;
      await this.plugin.recovery.writeJournal({
        path: file.path,
        docId: doc.id,
        baseRevision: this.baseRevision,
        savedAt: Date.now(),
        content: serializeDocument(doc, this.strokeCache),
      }, idle);
    } catch (e) {
      console.warn('HandNote journal write failed', e);
    }
  }

  // A grant is tied to this view/document and one generation of local settings.
  private appendGrant?: AbortSignal;
  private appendNotice?: {notice:Notice; until:number; items:number; pages:number};

  private notifyAppend(count:number, fresh:boolean) {
    const now=Date.now(), zh=currentLanguage()==='zh';
    const batch=this.appendNotice && now<this.appendNotice.until ? this.appendNotice : undefined;
    const items=(batch?.items??0)+count, pages=(batch?.pages??0)+Number(fresh);
    const counts=[
      items && (zh?items+' 个对象':items+(items===1?' item':' items')),
      pages && (zh?pages+' 页':pages+(pages===1?' page':' pages')),
    ];
    const text=(zh?'AI 已添加 ':'AI added ')+counts.filter(Boolean).join(zh?'、':' and ');
    if(batch) {
      batch.items=items;
      batch.pages=pages;
      batch.notice.setMessage(text);
    } else this.appendNotice={notice:new Notice(text,3500),until:now+3500,items,pages};
  }

  private offerAppend = (token:number,path:string):Receive => async (request,valid,withdrawn,waiting) => {
    if(token!==this.loadToken || path!==this.file?.path) return {outcome:'changed'};
    const doc=this.doc, file=this.file, editor=this.editor, base=this.baseText;
    const policy=this.plugin.appendPolicy.signal, seq=this.changeSeq;
    const signal=AbortSignal.any([withdrawn,policy]);
    const failure=():Outcome=>{
      if(policy.aborted) return {outcome:'policy_changed'};
      if(Date.now()>=request.expires) return {outcome:'expired'};
      if(this.observedRace || this.baseText!==base || this.doc!==doc || this.changeSeq!==seq) return {outcome:'changed'};
      return {outcome:'busy'};
    };
    if(!this.plugin.liveAccess.enabled || policy.aborted || (request.started??request.expires-lifetime)<=this.plugin.appendPolicyChanged) return {outcome:'policy_changed'};
    if(!doc || !file || !editor || !base || this.readOnly || this.recovered || doc.annotates ||
      this.observedRace || this.reviewingRecovery) return failure();
    // Never flush a live stroke or a text editor. Let normal autosave run. A
    // completed edit changes the base and requires the agent to reread.
    if(!await waitForInput(Math.min(this.plugin.appendWait,request.expires-Date.now()),
      ()=>editor.acceptingAppend && !this.dirty,signal)) return failure();
    const clean=()=>!signal.aborted && token===this.loadToken && this.file===file && file.path===path &&
      editor===this.editor && doc===this.doc && this.baseText===base && this.changeSeq===seq && !this.dirty &&
      !this.readOnly && !this.recovered && !this.reviewingRecovery && !this.observedRace &&
      editor.acceptingAppend && Date.now()<request.expires;
    if(!clean()) return failure();
    const packages=notePackages(this.app);
    if(request.markdown || (request.packed ? !await packages.matchesPackage(path,base,request.revision) :
      await shaText(base)!==request.revision || await packages.isPacked(path))) return {outcome:'changed'};
    const index=doc.pages.findIndex(p=>p.id===request.pageId);
    const page=doc.pages[index], fresh=request.newPage;
    if(!page || page.board || (page.doc && (!request.packed || fresh || doc.sources?.[page.doc.src]?.kind!=='pdf')) || !Array.isArray(request.items) || request.items.length>100 ||
      (fresh!==undefined && (typeof fresh!=='string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(fresh) ||
        doc.pages.some(p=>p.id===fresh)))) return {outcome:'unsupported'};
    const dest=fresh ? {...createPage(page.width,page.height,defaultBackground(page.background.kind)),id:fresh} : page;
    const originalItems=page.items;
    const plan=proposal(dest,request);
    if(!plan) return {outcome:'unsupported'};
    const {items,after,removed}=plan;
    if(!await valid() || !clean()) return failure();
    const mode=request.scope==='append' ? this.plugin.appendMode : 'ask';
    const automatic=mode==='auto' || (mode==='session' && this.appendGrant===policy);
    const confirmation:Confirmation=mode==='auto'?'automatic':mode==='session'?
      (automatic?'session':'session_granted'):'user';
    if(!automatic) {
      await waiting();
      if(!clean()) return failure();
      const approved=await confirmChange(this.contentEl,request,items,fresh?doc.pages.length+1:index+1,signal,mode==='session',removed);
      if(signal.aborted || Date.now()>=request.expires) return failure();
      if(!approved) return {outcome:'rejected'};
    }
    let result:Outcome|undefined;
    const save=async()=>{
      if(!clean() || !await valid()) return;
      if(!await this.strokeCache.prepare(doc,clean) || !clean()) return;
      const pages=doc.pages.slice();
      const target={...dest,items:after};
      if(fresh) pages.push(target); else pages[index]=target;
      const metadata={revision:doc.revision+1,modified:Date.now(),device:this.plugin.settings.deviceId};
      const next={...doc,...metadata,pages};
      const text=mergeRecords(serializeDocument(next,this.strokeCache),JSON.parse(base),doc,next);
      if(new TextEncoder().encode(text).length>33554432 || !clean() || !await valid()) return;
      // Serialise with autosaves, then compare the original again inside Vault.process.
      // No mutation of the live document on a stale request or failed disk write.
      try {
        if(request.packed) await packages.writeLive(path,text,base,request.revision,async()=>await valid() && clean());
        else await packages.writePlain(file,text,disk=>{
          if(disk!==base || !clean()) throw new SaveRace();
        });
      } catch (e) { if(e instanceof SaveRace) return; throw e; }
      // The user can resume editing during adapter I/O. Keep their new state
      // and let the existing conflict handler preserve the disk version.
      if(this.doc!==doc || this.editor!==editor || file.path!==path || this.changeSeq!==seq ||
        (!fresh && page.items!==originalItems)) {
        if(this.doc===doc) this.observedRace=true;
        result={outcome:'unknown'};return;
      }
      Object.assign(doc,metadata);
      this.baseRevision=this.lastWrittenRevision=doc.revision;
      this.baseText=text;
      editor.adoptAppend(fresh?target:page,after,!!fresh);
      this.changeSeq++;
      this.plugin.links?.opened(file,doc);
      if(!this.dirty) editor.setStatus('saved');
      result={outcome:'saved',confirmation};
      if(confirmation==='session_granted' && !policy.aborted && token===this.loadToken) this.appendGrant=policy;
      if(automatic) this.notifyAppend(items.length,!!fresh);
    };
    this.saving=this.saving.then(save).catch(()=>{result={outcome:'unknown'};});
    await this.saving;
    return result ?? (!clean()?failure():{outcome:'changed'});
  };

  private async checkJournal(doc: HandNoteDocument, disk: string): Promise<true | void> {
    const seq = this.changeSeq;
    const j = await this.plugin.recovery.readJournal(doc.id);
    if (!j || this.doc !== doc || this.changeSeq !== seq) return;
    if (sameRecoveryContent(disk, j.content)) {
      await this.plugin.recovery.clearJournal(doc.id);
      return;
    }
    const when = new Date(j.savedAt).toLocaleString();
    new RecoveryModal(this.app, when, journalStrokeCount(j.content), countStrokes(doc), (restore) => {
      if(this.doc===doc) this.reviewingRecovery=false;
      if (this.doc !== doc || !this.editor || this.changeSeq !== seq) return;
      if (restore) {
        const jdoc = restoreJournal(j.content, doc);
        if (!jdoc) {
          new Notice(t('journalRestoreFailed'), 10000);
          return;
        }
        // Base the restored state on the revision it was written against. If the file has moved on
        // since (e.g. a sync delivered a newer version), the next save keeps that version as a
        // conflict copy instead of overwriting it.
        jdoc.revision = doc.revision;
        this.baseRevision = j.baseRevision;
        this.appendGrant = undefined;
        this.doc = jdoc;
        this.editor.setDocument(jdoc, { keepCamera: true });
        this.markDirty();
      } else {
        void this.plugin.recovery.clearJournal(doc.id).catch(() => undefined);
      }
    }).open();
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // External changes (sync)
  // ---------------------------------------------------------------------------------------------

  private async onExternalModify(): Promise<void> {
    const file = this.file;
    const doc = this.doc;
    if (!file || !doc || !this.editor) return;
    await this.saving;
    let disk: string | null;
    try { disk = await this.readDisk(file); } catch (e) {
      console.warn('HandNote: changed file could not be read', e);
      return;
    }
    if (disk === null || doc !== this.doc || file !== this.file || !this.editor) return;
    const d = decideExternalChange(disk, { lastWrittenRevision: this.lastWrittenRevision, docId: doc.id, dirty: this.dirty || !!this.editor.isWriting, text: this.baseText });
    if (d === 'ignore-own-write') return;
    if (!this.readOnly && !this.editor.acceptingAppend) { this.observedRace = true; return; }
    if (d === 'keep-local-and-resolve-on-save') {
      // the next save will keep the disk version as a conflict copy before writing ours
      return;
    }
    try {
      const res = parseDocument(disk);
      if (res.recovered) {
        // a damaged version arrived (interrupted sync / write): keep the intact open version; the
        // next save keeps the damaged one as a conflict copy before writing
        new Notice(tf('damagedSyncNotice', { name: file.basename }), 12000);
        return;
      }
      if (d === 'preserve-and-reload' && this.baseText) {
        await this.preserveConflict(file, this.baseText, 'conflicting revision from sync');
        if (this.doc !== doc || this.file !== file || !this.editor || this.dirty || (!this.readOnly && !this.editor.acceptingAppend)) return;
      }
      bindPackageSources(res.doc, file.path);
      this.plugin.links?.opened(file, res.doc);
      this.appendGrant = undefined;
      this.doc = res.doc;
      this.baseRevision = res.doc.revision;
      this.lastWrittenRevision = res.doc.revision;
      this.baseText = disk;
      this.readOnly = res.readOnly;
      this.editor.setDocument(res.doc, { keepCamera: true });
      this.editor.setReadOnly(res.readOnly);
      this.editor.setStatus('saved');
      this.refreshReading();
      new Notice(tf('reloadedNotice', { name: file.basename }), 4000);
    } catch (e) {
      console.warn('HandNote: external change could not be parsed; keeping the open version', e);
    }
  }
}

export function countStrokes(d: HandNoteDocument): number {
  return d.pages.reduce((n, p) => n + p.strokes.length, 0);
}

export function peekRevision(text: string | null): number {
  if (!text) return 0;
  const m = /"revision":(\d+)/.exec(text.slice(0, 600));
  return m ? Number(m[1]) : 0;
}

export class RecoveryModal extends Modal {
  constructor(
    app: import('obsidian').App,
    private readonly when: string,
    private readonly journalStrokes: number | '—',
    private readonly diskStrokes: number,
    private readonly done: (restore: boolean) => void,
  ) {
    super(app);
  }
  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: t('Unsaved handwriting found') });
    contentEl.createEl('p', {
      text: tf('journalNotice', { when: this.when, journal: this.journalStrokes, disk: this.diskStrokes }),
    });
    const row = contentEl.createDiv({ cls: 'modal-button-container' });
    const restore = row.createEl('button', { text: t('Restore unsaved strokes'), cls: 'mod-cta' });
    const discard = row.createEl('button', { text: t('Discard') });
    restore.onclick = () => {
      this.done(true);
      this.close();
    };
    discard.onclick = () => {
      this.done(false);
      this.close();
    };
  }
  onClose(): void {
    this.contentEl.empty();
  }
}
