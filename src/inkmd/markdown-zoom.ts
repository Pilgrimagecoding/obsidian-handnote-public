import type { EditorView } from '@codemirror/view';
import { Platform, type MarkdownView } from 'obsidian';

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 8;

interface Surface {
  box: HTMLElement;
  sc: HTMLElement;
  sizer: HTMLElement;
  editor?: EditorView;
}

export interface MarkdownPosition {
  zoom: number;
  panX: number;
  baseWidth: number;
  baseLeft: number;
  scroll: number;
  screenTop: number;
}

/** Same fixed-width page in plain Markdown and ink mode. Keep CodeMirror's
 * scroll units and line wrapping intact, including when the toolbar moves. */
export function layoutMarkdown(ed: HTMLElement, sc: HTMLElement, sizer: HTMLElement | null,
  zoom: number, panX: number, baseWidth: number): void {
  const parent = ed.parentElement;
  ed.removeAttribute('data-hn-zoom-preview');
  // a 3D offset would make the note its own layer: blurred inside the scaled box on iPadOS
  const pan = panX ? (Platform.isIosApp && zoom !== 1 ? `translate(${panX}px, 0)` : `translate3d(${panX}px, 0, 0)`) : '';
  if (zoom === 1 || !sizer || !parent) {
    for (const k of ['width', 'height', 'min-width', 'max-width', 'transform', 'transform-origin']) ed.style.removeProperty(k);
    ed.removeAttribute('data-hn-zoom');
    if (sizer) {
      sizer.removeClass('hn-ink-zoomed');
      for (const k of ['width', 'min-width', 'max-width', 'margin-left']) sizer.style.removeProperty(k);
      if (pan) sizer.style.transform = pan;
      else sizer.style.removeProperty('transform');
    }
    return;
  }
  const z = zoom;
  // the note's width at 100 % — read before the box gets narrower (the note would follow it)
  const w = baseWidth || sizer.offsetWidth;
  // CodeMirror replaces the editor's class string on focus and blur. Losing
  // the transform origin or flex rule would shift the touch surface offscreen.
  const mode = Platform.isIosApp ? 'sharp' : 'standard';
  if (ed.dataset.hnZoom !== mode) ed.dataset.hnZoom = mode;
  ed.style.setProperty('width', `${parent.clientWidth / z}px`, 'important');
  ed.style.setProperty('min-width', `${parent.clientWidth / z}px`, 'important');
  ed.style.setProperty('max-width', `${parent.clientWidth / z}px`, 'important');
  ed.style.setProperty('height', `${parent.clientHeight / z}px`, 'important');
  ed.style.transform = `scale(${z})`;
  const cs = getComputedStyle(sc);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padR = parseFloat(cs.paddingRight) || 0;
  sizer.addClass('hn-ink-zoomed');
  sizer.style.setProperty('width', `${w}px`, 'important');
  sizer.style.setProperty('min-width', `${w}px`, 'important');
  sizer.style.setProperty('max-width', `${w}px`, 'important');
  // centred while narrower than the view; from the left edge when wider (moved by panX)
  sizer.style.setProperty('margin-left', `${Math.max(0, (sc.clientWidth - padL - padR - w) / 2)}px`, 'important');
  if (pan) sizer.style.transform = pan;
  else sizer.style.removeProperty('transform');
}

/** Some WebViews truncate scrollTop. At 350% that can move the text by
 * three screen pixels even after CodeMirror retries the same adjustment.
 * Keep subpixel scrolling where available, and respect clamped edges. */
export function setZoomScroll(sc: HTMLElement, top: number): void {
  sc.scrollTop = top;
  const error = Math.abs(sc.scrollTop - top);
  if (error > 0.5 && error < 1) sc.scrollTop = Math.round(top);
}

export function restoreScroll(sc: HTMLElement, from: MarkdownPosition): void {
  // The toolbar can move the editor origin without changing the page.
  const delta = (sc.getBoundingClientRect().top - from.screenTop) / from.zoom;
  setZoomScroll(sc, from.scroll > 0 ? from.scroll + delta : 0);
}

type Point = { x: number; y: number };
const mid = (a: Touch, b: Touch) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
const distance = (a: Touch, b: Touch) => Math.max(10, Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY));
const bounded = (z: number) => Math.abs(z - 1) < 0.02 ? 1 : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** One per Markdown tab. No ink layer, document write or editor lock for plain notes. */
export class MarkdownZoom {
  private active?: Surface;
  private file?: MarkdownView['file'];
  private zoom = 1;
  private pan = 0;
  private width = 0;
  private left = 0;
  private pinch?: { ids: number[]; start: Point; end: Point; distance: number; scale: number; rect: DOMRect };
  private drag?: { id: number; x: number; y: number; at: number; moving: boolean };
  private readingTouch?: { x: number; y: number; moved: boolean };
  private suppressTapUntil = 0;
  private observer?: ResizeObserver;
  private reset?: HTMLButtonElement;
  private readonly events = new AbortController();
  constructor(private md: MarkdownView, private editor: () => EditorView | null) {
    const root = md.contentEl;
    const opts = { capture: true, passive: false, signal: this.events.signal };
    root.addEventListener('wheel', e => this.wheel(e), opts);
    for (const name of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
      root.addEventListener(name, e => {
        this.guardReadingGesture(e);
        this.touch(e);
      }, opts);
    // Some WebViews follow a consumed touchend with compatibility mouse events.
    for (const name of ['click', 'dblclick'] as const) root.addEventListener(name, e => {
      if (!e.detail || performance.now() >= this.suppressTapUntil || this.md.getMode() !== 'preview') return;
      const el = e.target as Element;
      if (!el.closest?.('.markdown-preview-view') || el.closest('a, button, input, select, textarea, [contenteditable="true"], [role="button"]')) return;
      e.preventDefault();
      e.stopPropagation();
    }, opts);
  }

  private surface(): Surface | undefined {
    const root = this.md.contentEl;
    if (!this.md.file || root.hasClass('hn-ink-active') || this.events.signal.aborted) return;
    if (this.md.getMode() === 'source') {
      const editor = this.editor();
      const sizer = editor?.contentDOM.closest<HTMLElement>('.cm-sizer');
      if (editor && sizer) return { box: editor.dom, sc: editor.scrollDOM, sizer, editor };
    } else {
      const sc = root.querySelector<HTMLElement>('.markdown-reading-view .markdown-preview-view');
      const sizer = sc?.querySelector<HTMLElement>(':scope > .markdown-preview-sizer');
      if (sc && sizer) return { box: sc, sc, sizer };
    }
  }

  /** Changing files must never leak the preceding note's zoom into the next one. */
  sync(): void {
    if (!this.active) return;
    if (this.file !== this.md.file) { this.clear(); return; }
    if (!this.active.box.isConnected || (this.md.getMode() === 'source') !== !!this.active.editor) {
      const z = this.zoom;
      this.clear();
      this.resumeMode(z);
    }
  }

  /** Reading and editing lay out different DOM. Let Obsidian locate the
   * paragraph when switching modes, then zoom around the visible centre. */
  resumeMode(z: number): void {
    const file = this.md.file;
    const restore = () => {
      if (this.active || !file || file !== this.md.file || z === 1) return true;
      const s = this.surface();
      if (!s || !s.box.clientWidth || !s.sizer.offsetWidth) return false;
      this.center(s, z);
      return true;
    };
    if (!restore()) (this.md.contentEl.ownerDocument.defaultView ?? window).requestAnimationFrame(restore);
  }

  private begin(s: Surface): void {
    if (this.active?.box === s.box && this.file === this.md.file) return;
    this.clear();
    this.active = s;
    this.file = this.md.file;
    this.width = s.sizer.offsetWidth;
    this.left = s.sizer.offsetLeft;
    this.observer = new ResizeObserver(() => {
      if (this.active !== s) return;
      this.sync();
      if (this.active !== s || this.pinch || !s.box.parentElement?.clientWidth || !s.box.parentElement.clientHeight) return;
      if (this.zoom !== 1) this.layout(s);
    });
    if (s.box.parentElement) this.observer.observe(s.box.parentElement);
  }

  private clear(keepLayout = false): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.reset?.remove();
    this.reset = undefined;
    const s = this.active;
    if (s && !keepLayout) {
      layoutMarkdown(s.box, s.sc, s.sizer, 1, 0, 0);
      s.editor?.requestMeasure();
    }
    this.pinch = this.drag = this.active = undefined;
    this.pan = 0;
    this.zoom = 1;
  }

  destroy(): void {
    this.events.abort();
    this.clear();
  }

  /** Transfer the same editor, including its current line geometry, in a single frame. */
  take(editor: EditorView): MarkdownPosition | undefined {
    this.sync();
    const s = this.active;
    if (!s) return;
    if (this.file !== this.md.file || this.zoom === 1) { this.clear(); return; }
    const same = s.editor === editor;
    const sc = editor.scrollDOM;
    const pos = { zoom: this.zoom, panX: same ? this.pan - sc.scrollLeft : 0,
      baseWidth: same ? this.width : editor.contentDOM.closest<HTMLElement>('.cm-sizer')?.offsetWidth ?? 0,
      baseLeft: same ? this.left : 0, scroll: sc.scrollTop, screenTop: sc.getBoundingClientRect().top };
    this.clear(same);
    return pos;
  }

  canResume(editor: EditorView): boolean {
    return !this.events.signal.aborted && this.editor() === editor && !!editor.contentDOM.closest('.cm-sizer');
  }

  resume(editor: EditorView, pos: MarkdownPosition): void {
    const s = this.surface();
    if (!s || s.editor !== editor || pos.zoom === 1) return;
    this.begin(s);
    this.zoom = pos.zoom;
    this.width = pos.baseWidth;
    this.left = pos.baseLeft;
    this.pan = pos.panX;
    this.layout(s);
    restoreScroll(s.sc, pos);
  }

  private layout(s: Surface): void {
    layoutMarkdown(s.box, s.sc, s.sizer, this.zoom, this.pan, this.width);
    s.editor?.requestMeasure();
    if (this.zoom !== 1) {
      if (!this.reset) {
        const button = this.md.contentEl.createEl('button', { cls: 'hn-md-reset-zoom' });
        button.setAttribute('aria-label', '↺ 100%');
        button.addEventListener('click', () => { if (this.active) this.center(this.active, 1); });
        this.reset = button;
      }
      this.reset.textContent = Math.round(this.zoom * 100) + '% ↺';
    }
  }

  private center(s: Surface, z: number): void {
    const r = s.sc.getBoundingClientRect();
    const p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    this.begin(s);
    this.scale(s, z, p, p, r);
  }

  private moveX(s: Surface, x: number): void {
    // Revealing the caret may scroll even a hidden-overflow container.
    // Fold that offset into the next pan so both edges remain reachable.
    const left = s.sc.scrollLeft;
    if (left) {
      x -= left;
      s.sc.scrollLeft = 0;
    }
    const lo = Math.min(0, s.sc.clientWidth - this.width - s.sizer.offsetLeft * 2);
    // Ink can extend into the margin. A vertical swipe must not snap a
    // transferred position sideways. Permit moving back towards the text.
    this.pan = Math.max(Math.min(lo, this.pan), Math.min(Math.max(0, this.pan), x));
    s.sizer.style.transform = this.pan ? `translate(${this.pan}px, 0)` : '';
  }

  private scale(s: Surface, z: number, from: Point, to: Point, rect: DOMRect): void {
    const x = (from.x - rect.left) / this.zoom + s.sc.scrollLeft - s.sizer.offsetLeft - this.pan;
    const y = (from.y - rect.top) / this.zoom + s.sc.scrollTop;
    this.zoom = bounded(z);
    this.pan = 0;
    this.layout(s);
    s.sc.scrollLeft = 0;
    if (this.zoom !== 1) this.moveX(s, (to.x - rect.left) / this.zoom - x - s.sizer.offsetLeft);
    setZoomScroll(s.sc, y - (to.y - rect.top) / this.zoom);
    if (this.zoom === 1) this.clear();
  }

  private target(e: Event): Surface | undefined {
    this.sync();
    const s = this.active ?? this.surface();
    if (!s || !s.sc.contains(e.target as Node) || !s.sc.clientWidth || !s.sizer.offsetWidth) return;
    return s;
  }

  private wheel(e: WheelEvent): void {
    if (this.pinch || (!this.active && !e.ctrlKey && !e.metaKey)) return;
    const s = this.target(e);
    if (!s) return;
    if (e.ctrlKey || e.metaKey) {
      this.begin(s);
      const p = { x: e.clientX, y: e.clientY };
      this.scale(s, this.zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), p, p, s.sc.getBoundingClientRect());
    } else {
      const dx = e.deltaX || (e.shiftKey ? e.deltaY : 0);
      if (!dx && !Platform.isIosApp) return;
      const unit = (e.deltaMode === 1 ? 16 : 1) / this.zoom;
      if (dx) this.moveX(s, this.pan - dx * unit);
      if (!e.shiftKey) s.sc.scrollTop += e.deltaY * unit;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /** A pan is not a tap, including the last finger lifted after a pinch.
   * Leave native scrolling, selection and taps alone in the unscaled reader. */
  private guardReadingGesture(e: TouchEvent): void {
    if (this.md.getMode() !== 'preview') { this.readingTouch = undefined; return; }
    const f = e.touches[0];
    if (e.type === 'touchstart') {
      if (f && (e.touches.length === 1 || !this.readingTouch)) {
        this.suppressTapUntil = 0;
        this.readingTouch = (e.target as Element).closest?.('.markdown-preview-view') &&
          (f as Touch & { touchType?: string }).touchType !== 'stylus'
          ? { x: f.clientX, y: f.clientY, moved: false } : undefined;
      }
      if (e.touches.length >= 2 && this.readingTouch) this.readingTouch.moved = true;
      return;
    }
    const start = this.readingTouch;
    if (!start) return;
    const finger = f ?? e.changedTouches[0];
    if (finger && Math.hypot(finger.clientX - start.x, finger.clientY - start.y) >= 8) start.moved = true;
    if (e.type === 'touchmove') return;
    if (start.moved) {
      this.suppressTapUntil = performance.now() + 400;
      if (e.cancelable && e.type === 'touchend') e.preventDefault();
      e.stopPropagation();
    }
    if (!f || e.type === 'touchcancel') this.readingTouch = undefined;
  }

  private touch(e: TouchEvent): void {
    if (!this.active && (e.type !== 'touchstart' || e.touches.length !== 2)) return;
    const s = this.target(e);
    if (!s) return;
    const fingers = Array.from(e.touches);
    const p = this.pinch;
    if (p) {
      const [a,b] = p.ids.map(id => fingers.find(t => t.identifier === id));
      if (!a || !b || e.type === 'touchcancel') {
        this.pinch = undefined;
        if (e.type === 'touchcancel') {
          if (this.zoom === 1) this.clear();
          else this.layout(s);
        } else this.scale(s, p.scale, p.start, p.end, p.rect);
      } else if (e.type === 'touchmove') {
        p.end = mid(a,b);
        p.scale = bounded(this.zoom * distance(a,b) / p.distance);
        const dx = p.end.x - p.rect.left - (p.start.x - p.rect.left) * p.scale / this.zoom;
        const dy = p.end.y - p.rect.top - (p.start.y - p.rect.top) * p.scale / this.zoom;
        s.box.toggleAttribute('data-hn-zoom-preview', true);
        s.box.style.transform = `translate(${dx}px, ${dy}px) scale(${p.scale})`;
      }
    } else if (e.type === 'touchstart') {
      this.drag = undefined;
      if (fingers.some(t => (t as Touch & { touchType?: string }).touchType === 'stylus' || (t.target && !s.sc.contains(t.target as Node)))) return;
      if (fingers.length === 1 && this.zoom !== 1) {
        const f = fingers[0];
        this.drag = { id: f.identifier, x: f.clientX, y: f.clientY, at: e.timeStamp, moving: false };
        return;
      }
      if (fingers.length !== 2) return;
      this.begin(s);
      const [a,b] = fingers, start = mid(a,b);
      this.pinch = { ids: [a.identifier,b.identifier], start, end: start, distance: distance(a,b), scale: this.zoom, rect: s.sc.getBoundingClientRect() };
    } else {
      const d = this.drag, f = fingers[0];
      if (!d || e.type !== 'touchmove' || fingers.length !== 1 || f.identifier !== d.id) { this.drag = undefined; return; }
      if (!d.moving) {
        if (e.timeStamp - d.at > 350) { this.drag = undefined; return; }
        if (Math.hypot(f.clientX - d.x, f.clientY - d.y) < 8) return;
        d.moving = true;
      }
      this.moveX(s, this.pan + (f.clientX - d.x) / this.zoom);
      s.sc.scrollTop += (d.y - f.clientY) / this.zoom;
      d.x = f.clientX;
      d.y = f.clientY;
    }
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  }
}
