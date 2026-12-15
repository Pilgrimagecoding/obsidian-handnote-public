/**
 * PDF pages through PDF.js (0.9). HandNote does not bundle or download PDF.js: in Obsidian it uses
 * the copy that ships with Obsidian (`loadPdfJs()` from the Obsidian API, desktop and mobile), whose
 * worker Obsidian has already configured. Documents are opened with scripting, XFA and eval off;
 * nothing is fetched from the network (the bytes are passed in, fonts come from PDF.js itself).
 *
 * Only the small subset of the PDF.js API used here is typed (it is stable across PDF.js 2–5).
 */
import type { DocSource } from '../document/model';
import { DocError, type DocPageRenderer, type OutlineItem, type RenderedPage } from '../rendering/doc-layer';
import { LIMITS } from './detect';

export interface PdfViewport {
  width: number;
  height: number;
}
export interface PdfPage {
  rotate?: number;
  getViewport(o: { scale: number; rotation?: number }): PdfViewport;
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport; background?: string; annotationMode?: number; intent?: string }): { promise: Promise<void>; cancel(): void };
  cleanup?(): void;
}
/** A PDF.js outline (bookmark) node; `dest` is a named destination or an explicit array. */
export interface PdfOutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items?: PdfOutlineNode[];
}
export interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy(): Promise<void> | void;
  getOutline?(): Promise<PdfOutlineNode[] | null>;
  getDestination?(name: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
}

/** Bookmarks deeper than this, or more than this many in total, are not shown. */
const OUTLINE_MAX_DEPTH = 8;
const OUTLINE_MAX_ITEMS = 2000;

/**
 * The PDF's bookmarks with 1-based target pages (null when a bookmark points nowhere usable: a
 * web link, a broken destination). Titles are plain text, trimmed to 300 characters.
 */
export async function pdfOutline(doc: PdfDocument): Promise<OutlineItem[]> {
  if (!doc.getOutline) return [];
  const raw = await doc.getOutline().catch(() => null);
  if (!raw?.length) return [];
  let count = 0;
  const pageOf = async (dest: PdfOutlineNode['dest']): Promise<number | null> => {
    try {
      let arr: unknown[] | null = null;
      if (typeof dest === 'string') arr = doc.getDestination ? await doc.getDestination(dest) : null;
      else if (Array.isArray(dest)) arr = dest;
      const ref = arr?.[0];
      if (ref == null) return null;
      let index: number | null = null;
      if (typeof ref === 'number') index = ref; // some writers store a page index instead of a reference
      else if (typeof ref === 'object' && doc.getPageIndex) index = await doc.getPageIndex(ref);
      if (index === null || !Number.isInteger(index) || index < 0 || index >= doc.numPages) return null;
      return index + 1;
    } catch {
      return null;
    }
  };
  const walk = async (nodes: PdfOutlineNode[], depth: number): Promise<OutlineItem[]> => {
    const out: OutlineItem[] = [];
    for (const n of nodes) {
      if (count >= OUTLINE_MAX_ITEMS) break;
      count++;
      const title = String(n.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || '…';
      const items = depth < OUTLINE_MAX_DEPTH && n.items?.length ? await walk(n.items, depth + 1) : [];
      out.push({ title, page: await pageOf(n.dest), items });
    }
    return out;
  };
  return walk(raw, 1);
}
export interface PdfJsLib {
  getDocument(src: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy?(): Promise<void> | void; onPassword?: unknown };
}

/** Options that keep PDF.js from running code from the file or touching the network. */
const SAFE: Record<string, unknown> = {
  isEvalSupported: false,
  enableXfa: false,
  disableAutoFetch: true,
  disableStream: true,
  stopAtErrors: false,
};

/** Takes ownership of data: PDF.js transfers its buffer to its worker. */
export async function openPdf(lib: PdfJsLib, data: Uint8Array, signal?: AbortSignal): Promise<PdfDocument> {
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  const task = lib.getDocument({ data, ...SAFE });
  let abort: (() => void) | undefined;
  try {
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new DOMException('cancelled', 'AbortError'));
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    return await Promise.race([task.promise, cancelled]);
  } catch (e) {
    // A failed or cancelled loading task still owns worker memory until destroyed.
    await Promise.resolve().then(() => task.destroy?.()).catch(() => undefined);
    const name = (e as { name?: string })?.name ?? '';
    if (name === 'AbortError' || signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    if (name === 'PasswordException') throw new DocError('unsupported', 'the PDF is password-protected');
    if (name === 'InvalidPDFException') throw new DocError('damaged', 'the PDF is damaged');
    throw new DocError('failed', String((e as Error)?.message ?? e));
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

export class PdfPageLimitError extends DocError {
  constructor(readonly pages: number) {
    super('too-large', `The PDF has ${pages} pages, above the ${LIMITS.maxPdfPages} page limit. Split it into smaller PDFs; no pages have been imported.`);
  }
}

/** Page sizes in points (PDF user space, rotation applied), for the pages of a new note. */
export async function pdfPageSizes(doc: PdfDocument, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<{ width: number; height: number }[]> {
  const n = doc.numPages;
  if (!Number.isInteger(n) || n < 1) throw new DocError('damaged', 'the PDF has no valid pages');
  if (n > LIMITS.maxPdfPages) throw new PdfPageLimitError(n);
  const out: { width: number; height: number }[] = [];
  for (let i = 1; i <= n; i++) {
    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    const p = await doc.getPage(i);
    try {
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      const v = p.getViewport({ scale: 1 });
      out.push({ width: Math.max(20, Math.min(14400, v.width)), height: Math.max(20, Math.min(14400, v.height)) });
    } finally {
      p.cleanup?.();
    }
    if (onProgress && (i % 10 === 0 || i === n)) onProgress(i, n);
    if (i % 25 === 0) await new Promise<void>((r) => setTimeout(r, 0));
  }
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  return out;
}

/** Consume the buffer and finish teardown before the caller can reopen/render the stored PDF. */
export async function inspectPdf(lib: PdfJsLib, data: Uint8Array, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<{ width: number; height: number }[]> {
  const pdf = await openPdf(lib, data, signal);
  let disposal: Promise<void> | undefined;
  const dispose = () => disposal ??= Promise.resolve().then(() => pdf.destroy());
  let abort: (() => void) | undefined;
  try {
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => {
        // Cancel even if getPage is still waiting on a complex/broken page in the worker.
        void dispose().catch(() => undefined);
        reject(new DOMException('cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    return await Promise.race([pdfPageSizes(pdf, onProgress, signal), cancelled]);
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    await dispose();
  }
}

/**
 * The page renderer for PDF sources: opens each file once (the last few stay open), renders one
 * page at a time into a canvas.
 */
export class PdfRenderer implements DocPageRenderer {
  private open = new Map<string, { doc: Promise<PdfDocument>; used: number }>();

  constructor(
    private readonly lib: () => Promise<PdfJsLib>,
    /** Bytes of the source file; reject with DocError('missing') when it cannot be found. */
    private readonly read: (src: DocSource) => Promise<ArrayBuffer>,
    private readonly keepOpen = 3,
  ) {}

  private docFor(src: DocSource): Promise<PdfDocument> {
    const key = `${src.id}|${src.path}`;
    const hit = this.open.get(key);
    if (hit) {
      hit.used = Date.now();
      return hit.doc;
    }
    const doc = (async () => openPdf(await this.lib(), new Uint8Array(await this.read(src))))();
    this.open.set(key, { doc, used: Date.now() });
    doc.catch(() => this.open.delete(key));
    if (this.open.size > this.keepOpen) {
      const oldest = [...this.open.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      this.open.delete(oldest[0]);
      void oldest[1].doc.then((d) => d.destroy()).catch(() => undefined);
    }
    return doc;
  }

  async render(src: DocSource, n: number, w: number, h: number, signal: AbortSignal): Promise<RenderedPage> {
    if (src.kind !== 'pdf') throw new DocError('unsupported', `${src.kind} pages are not rendered by the PDF renderer`);
    signal.throwIfAborted();
    const doc = await this.docFor(src);
    signal.throwIfAborted();
    if (n < 1 || n > doc.numPages) throw new DocError('damaged', `page ${n} is not in the PDF any more`);
    const page = await doc.getPage(n);
    if (signal.aborted) {
      page.cleanup?.();
      signal.throwIfAborted();
    }
    const base = page.getViewport({ scale: 1 });
    const scale = Math.max(0.05, Math.min(w / base.width, h / base.height));
    const vp = page.getViewport({ scale });
    const canvas = createEl('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      canvas.width = canvas.height = 0;
      page.cleanup?.();
      throw new DocError('failed', 'no canvas');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    try {
      const task = page.render({ canvasContext: ctx, viewport: vp, intent: 'display' });
      const abort = () => task.cancel();
      signal.addEventListener('abort', abort);
      try {
        await task.promise;
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener('abort', abort);
      }
    } catch (error) {
      // An obsolete zoom can be cancelled before it ever reaches the cache.
      canvas.width = canvas.height = 0;
      throw error;
    } finally {
      page.cleanup?.();
    }
    return {
      image: canvas,
      width: canvas.width,
      height: canvas.height,
      release: () => {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  }

  async outline(src: DocSource): Promise<OutlineItem[]> {
    if (src.kind !== 'pdf') return [];
    return pdfOutline(await this.docFor(src));
  }

  /** Close every open document (plugin unload). */
  async dispose(): Promise<void> {
    const all = [...this.open.values()];
    this.open.clear();
    await Promise.all(all.map((x) => x.doc.then((d) => d.destroy()).catch(() => undefined)));
  }
}
