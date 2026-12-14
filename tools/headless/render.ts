import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium, type Browser, type Page as Tab } from 'playwright-core';
import { imageSize } from 'image-size';
import { roughBox } from '../../src/rendering/board-index';
import { hasImport, pageOf, type Note, type Region } from './core';
import { pdfSource } from './sources';
import { overview } from './layout';
import type { Input, Measure } from './paint';
import { check, NoteError } from './vault';

function images(note: Note, page: Input['page']) {
  const assets: Input['assets'] = Object.create(null);
  const seen = new Set<string>();
  let pixels = 0;
  for (const it of page.items) {
    if (it.type !== 'image' || seen.has(it.src)) continue;
    seen.add(it.src);
    let url = it.src;
    if (url.startsWith('asset:')) {
      const id = url.slice(6);
      check(note.doc.assets && Object.hasOwn(note.doc.assets, id), 'Missing embedded image.');
      const { mime, data } = note.doc.assets[id];
      assets[id] = { mime, data };
      url = 'data:' + mime + ';base64,' + data;
    }
    const match = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+=*)$/.exec(url);
    check(match, 'Only embedded PNG, JPEG and WebP images can be rendered.');
    try {
      const { width, height, type } = imageSize(Buffer.from(match[2], 'base64'));
      if ((type === 'jpg' ? 'jpeg' : type) !== match[1] || !width || !height || Math.max(width, height) > 8192) throw Error();
      pixels += width * height;
    } catch { throw new NoteError('Invalid or oversized embedded image.'); }
    check(pixels <= 16000000 && seen.size <= 128, 'Embedded images exceed the page budget.');
  }
  return assets;
}

export async function launch() {
  const executablePath = process.env.HANDNOTE_CHROMIUM;
  return chromium.launch({
    ...(executablePath ? { executablePath } : { channel: process.env.HANDNOTE_BROWSER || 'chrome' }),
    headless: true, chromiumSandbox: true, timeout: 15000,
  }).catch(() => { throw new NoteError('Cannot start sandboxed Chrome. Set HANDNOTE_CHROMIUM to an installed browser.'); });
}

type Pdf=Awaited<ReturnType<typeof pdfSource>>['source'];
async function withTab<T>(browser: Browser, math:boolean, action:(tab:Tab)=>Promise<T>, pdf?:Pdf) {
  // Reuse only the browser process. Every page gets a new offline context,
  // including new globals, image resolver, geometry and font caches.
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  try {
    const tab = await context.newPage();
    // Only serve pinned, local resources. No file:// access, HTTP listener or remote fetch.
    const origin = 'https://handnote.invalid';
    await tab.route('**/*', async route => {
      const {origin:host,pathname:p,searchParams} = new URL(route.request().url());
      if (!pdf || host!==origin) return route.abort();
      if (p==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
      if (p==='/source.pdf') {
        try {
          const body=await pdf.read(Number(searchParams.get('from')),Number(searchParams.get('to')));
          return await route.fulfill({contentType:'application/pdf',body});
        } catch { return route.abort().catch(()=>{}); }
      }
      if (/^\/(pdf(\.worker)?\.min\.mjs|(cmaps|standard_fonts|iccs|wasm)\/[\w.-]+\.(ttf|pfb|bcmap|icc|wasm|js))$/.test(p))
        return route.fulfill({path:fileURLToPath(new URL('./pdf'+p,import.meta.url))}).catch(()=>route.abort());
      await route.abort();
    });
    if (pdf) await tab.goto(origin);
    else await tab.setContent('<!doctype html><html><head></head><body></body></html>');
    if (math)
      await tab.addStyleTag({ path: fileURLToPath(new URL('./math.css', import.meta.url)) });
    await tab.addScriptTag({ path: fileURLToPath(new URL('./paint.js', import.meta.url)) });
    return await action(tab);
  } finally {
    await context.close().catch(() => {});
  }
}

// One session per sequential stdio server. Only PNGs and paint warnings are
// reused. File access, revision checks and metadata always use a fresh snapshot.
type Output = Awaited<ReturnType<typeof import('./paint').render>>;
const MAX_CHARS = 12 * 1024 * 1024;
export class RenderSession {
  private browser?: Browser;
  private idle?: NodeJS.Timeout;
  private cache = new Map<string, Output>();
  private chars = 0;

  async close() {
    clearTimeout(this.idle);
    this.cache.clear();
    this.chars = 0;
    const browser = this.browser;
    this.browser = undefined;
    await browser?.close().catch(() => {});
  }

  constructor(private cacheEnabled=true) {}

  private async use<T>(signal:AbortSignal|undefined, action:(browser:Browser)=>Promise<T>, pdf=false) {
    clearTimeout(this.idle);
    signal?.throwIfAborted();
    try {
      if (!this.browser?.isConnected()) this.browser=await launch();
      const browser=this.browser;
      const stop=()=>{void browser.close().catch(()=>{});};
      const timeout=setTimeout(stop,20000);
      signal?.addEventListener('abort',stop,{once:true});
      try {
        signal?.throwIfAborted();
        const out=await action(browser);
        signal?.throwIfAborted();
        return out;
      } catch (e) {
        await this.close();
        signal?.throwIfAborted();
        if(e instanceof NoteError) throw e;
        if(pdf) throw new NoteError('Cannot render PDF. Check encryption, corruption, page geometry and rendering limits.');
        throw new NoteError('Rendering failed, browser exited or timed out. Retry a smaller region or check fonts.');
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort',stop);
      }
    } finally {
      if(!this.cacheEnabled) await this.close();
      else {
        this.idle=setTimeout(()=>void this.close(),30000);
        this.idle.unref();
      }
    }
  }

  async measure(items:Measure[],signal?:AbortSignal) {
    if(!items.length) return [];
    return this.use(signal,browser=>withTab(browser,items.some(m=>m.item.type==='formula'),
      tab=>tab.evaluate(json=>(globalThis as typeof globalThis & {handnote:typeof import('./paint')})
        .handnote.measure(JSON.parse(json)),JSON.stringify(items))));
  }

  async paint(key: string, input: () => Input, pdf?:Pdf, signal?:AbortSignal) {
    signal?.throwIfAborted();
    const cached=this.cache.get(key);
    if(cached) {
      this.cache.delete(key);
      this.cache.set(key,cached);
      return {...cached,cacheHit:true};
    }
    const job=input();
    const output=await this.use(signal,browser=>withTab(browser,job.page.items.some(it=>it.type==='formula'),
      tab=>tab.evaluate(json=>(globalThis as typeof globalThis & {handnote:typeof import('./paint')})
        .handnote.render(JSON.parse(json)),JSON.stringify(job)),pdf),!!pdf);
    check(output.data && output.data.length < 44000000,'Invalid or excessive PNG output.');
    if(this.cacheEnabled && output.data.length<=8000000) {
      while(this.cache.size>=24 || this.chars+output.data.length>MAX_CHARS) {
        const oldest=this.cache.keys().next().value!;
        this.chars-=this.cache.get(oldest)!.data.length;
        this.cache.delete(oldest);
      }
      this.cache.set(key,output);
      this.chars+=output.data.length;
    }
    return {...output,cacheHit:false};
  }
}

export function regions(note: Note, number: number) {
  const { page, meta } = pageOf(note, number);
  return { ...meta, ...overview(page, meta.bounds) };
}

function croppedPage(page: Input['page'], [x, y, w, h]: Region) {
  // Match paintStrokes' culling threshold and rough bounds (including saved
  // geometry). Preserve offscreen highlighters to retain color-group order.
  if (page.strokes.length < 512) return page;
  const strokes = page.strokes.filter(s => {
    if (s.tool === 'highlighter') return true;
    const [left, top, right, bottom] = roughBox(s);
    return left <= x + w && right >= x && top <= y + h && bottom >= y;
  });
  return { ...page, strokes };
}

export async function render(note: Note, number: number, options: {
  bbox?: Region; scale?: number; layer?: 'combined'|'pdf'|'ink'; background?: Input['background']; thumbnail?: boolean;
  regionId?: string; revision?: string; signal?:AbortSignal; pixelsLeft?:number;
} = {}, session?: RenderSession) {
  const { page, meta } = pageOf(note, number);
  const layer=options.layer ?? 'combined';
  check(['combined','pdf','ink'].includes(layer) && (layer!=='pdf' || hasImport(page)), 'Invalid layer or no PDF source.');
  check(!note.incomplete.has(number), 'Incomplete page. Inspect warnings before using this file.');
  const { x, y, w, h } = meta.bounds;
  check(options.regionId === undefined || !options.bbox && options.revision === meta.revision,
    'For a numbered region, pass the overview revision and omit bbox.');
  const layout = options.thumbnail || options.regionId !== undefined ? overview(page, meta.bounds) : undefined;
  const selected = layout?.regions.find(r => r.id === options.regionId);
  check(options.regionId === undefined || selected, 'Unknown region. Read the page overview again.');
  const region: Region = options.bbox ?? selected?.bbox ?? [x, y, w, h];
  const [left, top, width, height] = region;
  check(region.length === 4 && region.every(n => Number.isFinite(n) && Math.abs(n) <= 1e7) &&
    width > 0 && height > 0 && (page.board || left >= 0 && top >= 0 && left + width <= w && top + height <= h),
    'Invalid region. Use [x,y,width,height] in page units.');
  const scale = options.thumbnail ? Math.min(1, 768 / Math.max(w,h)) : options.scale ?? selected?.scale ?? 1;
  const background = options.background ?? 'original';
  check(['original','light','neutral','ai'].includes(background), 'Unknown background mode.');
  const px = Math.ceil(width * scale), py = Math.ceil(height * scale);
  check(scale > 0 && scale <= 16 && px * py <= 8000000 && Math.max(px,py) <= 8192, 'Scale exceeds 16 or output exceeds 8 MP / 8192 px. Use a smaller region.');
  check(page.items.filter(i => i.type === 'formula').length <= 200, 'Too many formulas for one render.');
  check(px*py<=(options.pixelsLeft??8000000),'Batch exceeds 8 MP total. Reduce scale or split the batch.');
  options.signal?.throwIfAborted();
  const pdf=hasImport(page) && layer!=='ink' ? await pdfSource(note,page,options.signal) : undefined;
  const key = createHash('sha256').update(JSON.stringify([
    meta.path, meta.noteId, meta.pageRevision, region, scale, background, layer, pdf?.meta.revision,
  ])).digest('hex');
  const worker = session ?? new RenderSession();
  const { data, warnings, cacheHit, source } = await worker.paint(key, () => ({
    page: layer==='pdf' ? {...page,items:[],strokes:[]} : options.bbox || selected ? croppedPage(page, region) : page,
    pdf:pdf && {number:pdf.meta.page,pages:pdf.meta.pages,size:pdf.source.size},
    assets: layer==='pdf' ? {} : images(note, page), region, scale, width: px, height: py, background,
  }),pdf?.source,options.signal).finally(async () => {
    try {await pdf?.source.close();} finally {if (!session) await worker.close();}
  });
  return { data, meta: {
    ...meta, warnings: [...meta.warnings, ...warnings], region, scale, width: px, height: py, background,
    pageToPixel: [scale, 0, 0, scale, -left * scale, -top * scale],
    layer, pdf:pdf && {...pdf.meta,...source,rangeBytes:pdf.source.transferred}, cacheHit, regionId: selected?.id,
    ...(options.thumbnail ? layout : {}),
  } };
}
