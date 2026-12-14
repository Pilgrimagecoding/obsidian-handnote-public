import { createHash } from 'node:crypto';
import { validateDocument } from '../../src/document/codec';
import { FORMAT_ID, FORMAT_VERSION, MAX_ENGINE, type HandNoteDocument, type Page, type Stroke } from '../../src/document/model';
import { itemBounds, type Item } from '../../src/document/items';
import { GeometryCache } from '../../src/document/geometry-cache';
import { cachedStrokeBox, pageRenderBox } from '../../src/rendering/paint';
import type { Bounds } from '../../src/document/board';
import { check, NoteError, type Vault } from './vault';

const known = {
  note: 'format version id created modified revision device annotates sources pages assets',
  page: 'id width height background strokes items board doc bookmark',
  stroke: 'id tool color params zoom hasPressure engine created enc pts tilt cut dash g a sp genc geo',
  item: 'id type x y w h created rot g anchor text size color font bold italic align autoWidth latex src natW natH crop kind stroke strokeWidth fill fillOpacity points a b c c2 pts from to dash arrowStart arrowEnd head vfirst label root theme layout scale',
  asset: 'id mime w h data',
  source: 'id kind path name size sha256 pages imported layout entry layoutEntry containerId',
};

// Hash the original records rather than re-encoding decoded strokes. Resolving the
// references matters: modifying a shared image need not change the page JSON.
function pageVersions(doc: HandNoteDocument, rawPages: unknown[]) {
  const resources = new Map<string, string>();
  function digest(key: string, resource: unknown) {
    if (!resources.has(key)) resources.set(key, createHash('sha256').update(JSON.stringify(resource ?? null)).digest('hex'));
    return resources.get(key)!;
  }
  return doc.pages.map((p, i) => {
    const hash = createHash('sha256').update('handnote-page-v1\n' + doc.version + '\n').update(JSON.stringify(rawPages[i]));
    const assets = new Set<string>(), sources = new Set<string>();
    for (const it of p.items) if (it.type === 'image' && it.src.startsWith('asset:')) assets.add(it.src.slice(6));
    if (p.doc) sources.add(p.doc.src);
    for (const f of p.board?.frames ?? []) if (f.doc) sources.add(f.doc.src);
    for (const id of assets) hash.update('A' + digest('A' + id, doc.assets && Object.hasOwn(doc.assets, id) ? doc.assets[id] : null));
    for (const id of sources) hash.update('S' + digest('S' + id, doc.sources && Object.hasOwn(doc.sources, id) ? doc.sources[id] : null));
    return hash.digest('hex');
  });
}

export function parse(bytes: Buffer) {
  let raw;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new NoteError('Invalid UTF-8 or damaged JSON. Check the source in HandNote.'); }
  check(raw?.format === FORMAT_ID, 'Not a HandNote file.');
  check(Number.isInteger(raw.version) && raw.version > 0 && raw.version <= FORMAT_VERSION, 'Unsupported HandNote version.');
  check(Array.isArray(raw.pages) && raw.pages.length && raw.pages.length <= 10000, 'Invalid page list or over 10,000 pages.');
  check(Array.isArray(raw.assets ?? []) && Array.isArray(raw.sources ?? []), 'Invalid assets or imports.');
  const extra = new Set<string>();
  const incomplete = new Set<number>();
  const warnings: string[] = [];
  function inspect(obj: Record<string, unknown>, type: keyof typeof known) {
    check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Malformed ' + type + '.');
    for (const key of Object.keys(obj)) {
      if (extra.size < 20 && !known[type].split(' ').includes(key)) extra.add(type + '.' + key.slice(0, 60));
    }
  }
  inspect(raw, 'note');
  for (const type of ['asset','source'] as const) {
    const ids = new Set<string>();
    for (const record of raw[type + 's'] ?? []) {
      inspect(record, type);
      check(!ids.has(record.id) && !['__proto__','constructor','prototype'].includes(record.id), 'Invalid or duplicate resource ID.');
      ids.add(record.id);
    }
  }
  let count = 0, points = 0;
  const pageIds = new Set<string>();
  for (const p of raw.pages) {
    inspect(p, 'page');
    check(typeof p.id === 'string' && p.id.length > 0 && !pageIds.has(p.id), 'Missing or duplicate page ID.');
    pageIds.add(p.id);
    check(Number.isFinite(p.width) && Number.isFinite(p.height) && p.width > 10 && p.height > 10 &&
      p.width <= 2e6 && p.height <= 2e6 && Array.isArray(p.strokes) && Array.isArray(p.items ?? []), 'Invalid page geometry or contents.');
    count += p.strokes.length + (p.items?.length ?? 0);
    check(count <= 50000, 'Too many objects (50,000 maximum).');
    for (const s of p.strokes) {
      inspect(s, 'stroke');
      check(s.engine === undefined || Number.isInteger(s.engine) && s.engine <= MAX_ENGINE, 'Unsupported stroke engine.');
      check(Array.isArray(s.pts) && s.pts.every((n: number) => Number.isFinite(n) && Math.abs(n) <= 1e9), 'Invalid stroke samples.');
      if (s.geo && (s.genc !== 'g1' || !Array.isArray(s.geo) || s.geo.length % 3)) warnings.push('Stored geometry unavailable. Rebuilding from samples.');
      points += (s.pts?.length ?? 0) / 4 + (s.geo?.length ?? 0) / 3;
      check(points <= 1500000, 'Too many stroke points.');
    }
    for (const it of p.items ?? []) inspect(it, 'item');
  }
  const { doc } = validateDocument(raw, warnings);
  check(doc.pages.length === raw.pages.length, 'Invalid page record.');
  for (const [index, page] of doc.pages.entries()) {
    const p = raw.pages[index];
    const flag = (reason: string) => {
      incomplete.add(index + 1);
      warnings.push(reason + ' on page ' + (index + 1));
    };
    if (page.strokes.length !== p.strokes.length || page.items.length !== (p.items?.length ?? 0)) flag('Objects skipped');
    if (p.doc && !page.doc || p.board && !page.board || page.board && (page.board.frames.length !== (p.board.frames?.length ?? 0) ||
      page.board.frames.some((frame, j) => p.board.frames[j].doc && !frame.doc))) flag('Invalid background reference');
    for (const [i, item] of page.items.entries()) {
      const original = p.items[i];
      if (item.type === 'shape' && item.kind !== original?.kind) flag('Unsupported shape');
      if (item.type === 'formula' && original?.latex !== item.latex || item.type === 'text' && original?.text !== item.text)
        flag('Content truncated');
    }
  }
  if (extra.size) warnings.push('Unrecognized fields ignored: ' + [...extra].join(', '));
  if (doc.annotates) warnings.push('Ink in saved coordinates. Use get_objects with strokes=true for Markdown context. Live line wrapping is unknown.');
  if (doc.pages.some(hasImport)) warnings.push('Document underlays require an intact PDF source. Office and board imports support ink only.');
  if (doc.pages.some(p => p.items.some(it => it.type === 'formula'))) warnings.push('Typeset with local KaTeX. Fonts and spacing can differ from Obsidian.');
  return { raw, doc, incomplete, pageRevisions: pageVersions(doc, raw.pages),
    warnings: [...new Set(warnings)].slice(0, 40).map(s => s.slice(0, 500)) };
}

export function hasImport(page: Page) {
  return !!page.doc || !!page.board?.frames.some(f => f.doc);
}

export async function readNote(vault: Vault, note: string, revision?: string) {
  const { bytes, packed, revision:hash, entries } = await vault.read(note);
  check(!revision || hash === revision, 'Revision changed. Read note info again.','REVISION_CHANGED');
  const { doc, warnings, incomplete, pageRevisions, raw } = parse(bytes);
  const source = { path: note, noteId: doc.id, revision: hash, savedRevision: doc.revision, formatVersion: doc.version, packed, warnings };
  return { doc, source, incomplete, pageRevisions, vault, raw, entries };
}
export type Note = Awaited<ReturnType<typeof readNote>>;
export type Region = [number, number, number, number];

export function pageOf(note: Note, number: number) {
  const page = note.doc.pages[number - 1];
  check(page && Number.isInteger(number), 'Unknown page. Page numbers start at 1.');
  return { page, meta: { ...note.source, page: number, pageId: page.id,
    pageRevision: note.pageRevisions[number - 1], bounds: pageRenderBox(page) } };
}

export function counts(page: Page) {
  const result = { stroke: page.strokes.length, text: 0, shape: 0, formula: 0, image: 0, mindmap: 0 };
  for (const item of page.items) result[item.type]++;
  return result;
}

export function info(note: Note, offset = 0, limit = 100) {
  const { pages, annotates, created, modified } = note.doc;
  return {
    ...note.source, created, modified, annotates, pageCount: pages.length,
    pages: pages.slice(offset, offset + limit).map((p, i) => ({
      page: offset + i + 1, pageId: p.id, pageRevision: note.pageRevisions[offset + i], bounds: pageRenderBox(p), counts: counts(p),
      board: !!p.board, frames: p.board?.frames.length, imported: hasImport(p), incomplete: note.incomplete.has(offset + i + 1),
      sourceKind: p.doc && note.doc.sources?.[p.doc.src]?.kind, sourcePage: p.doc?.n,
      source: p.doc && note.doc.sources?.[p.doc.src],
      preview: p.items.find(it => it.type === 'text')?.text.slice(0, 160),
    })),
    next: offset + limit < pages.length ? offset + limit : null,
  };
}

function intersects(box: Bounds, [x, y, w, h]: Region) {
  return box.x <= x + w && box.y <= y + h && box.x + box.w >= x && box.y + box.h >= y;
}

function native(it: Item) {
  const common = { id: it.id, type: it.type, declared:{x:it.x,y:it.y,w:it.w,h:it.h}, bbox: itemBounds(it), group: it.g, rotation: it.rot, anchor: it.anchor };
  switch (it.type) {
    case 'text': return { ...common, text: it.text, latex: it.latex, size: it.size, font: it.font, color: it.color, bold:it.bold,italic:it.italic,autoWidth:it.autoWidth };
    case 'formula': return { ...common, latex: it.latex, size: it.size, color: it.color };
    case 'shape': return { ...common, kind: it.kind, text: it.label?.text, from: it.from, to: it.to,
      a: it.a, b: it.b, c: it.c, c2: it.c2, points: it.pts ?? it.points, verticalFirst: it.vfirst,
      arrowStart: it.arrowStart ?? false, arrowEnd: it.arrowEnd ?? (it.kind === 'arrow' || it.kind === 'elbow') };
    case 'image': return { ...common, width: it.natW, height: it.natH, embedded: /^(asset:|data:)/.test(it.src), crop: it.crop };
    case 'mindmap': return { ...common, tree: it.root,scale:it.scale };
  }
}

export function objects(note: Note, number: number, opts: {
  bbox?: Region; offset?: number; limit?: number; strokes?: boolean; raw?: boolean;
} = {}) {
  const { page, meta } = pageOf(note, number);
  const offset = opts.offset ?? 0, limit = opts.limit ?? 100;
  let total = 0, size = 0;
  const result: object[] = [];
  function collect(box: Bounds, create: () => object) {
    if (opts.bbox && !intersects(box, opts.bbox)) return;
    if (total++ < offset || result.length >= limit || size >= 256000) return;
    const value = create();
    size += JSON.stringify(value).length;
    check(size < 2000000 || opts.raw, 'Object too large to return via MCP.');
    result.push(value);
  }
  for (const it of page.items) collect(itemBounds(it), () => native(it));
  for (const f of page.board?.frames ?? []) {
    const bbox = { x: f.x, y: f.y, w: f.width, h: f.height };
    collect(bbox, () => ({ type: 'frame', id: f.id, bbox, doc: f.doc }));
  }
  if (opts.strokes || opts.raw) {
    const strokeBox = cachedStrokeBox(new GeometryCache());
    for (const [i, s] of page.strokes.entries()) {
      const bbox = strokeBox(s);
      if (bbox) collect(bbox, () => strokeObject(s, i, bbox, opts.raw));
    }
  }
  return { ...meta, total, objects: result, next: offset + result.length < total ? offset + result.length : null };
}

function strokeObject(s: Stroke, index: number, bbox: Bounds, raw = false) {
  return { type: 'stroke', id: s.id, index, bbox, tool: s.tool, color: s.color, group: s.g,
    anchor: s.anchor, span: s.span, created: s.created, samples: raw ? s.samples : undefined,
    geometry: raw ? s.geom : undefined, params: raw ? s.params : undefined, engine: raw ? s.engine : undefined };
}
