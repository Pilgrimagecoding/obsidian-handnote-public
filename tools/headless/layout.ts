import type { Bounds } from '../../src/document/board';
import { GeometryCache } from '../../src/document/geometry-cache';
import { isLine, itemBounds } from '../../src/document/items';
import { arrowSize } from '../../src/rendering/items-paint';
import type { Page } from '../../src/document/model';
import { cachedStrokeBox } from '../../src/rendering/paint';
import { counts, type Region } from './core';

type Mark = { x: number; y: number; right: number; bottom: number; ink: boolean };
const MAX_REGIONS = 32;

// Recursive whitespace cuts, never slicing through a mark. On dense pages
// prefer a smaller gap near the middle over a single illegible full-page crop.
function split(marks: Mark[], unit: number) {
  let best = 0, index = 0;
  let direction: 'x' | 'y' = 'x', midpoint = 0;
  let ordered: Mark[] = [];
  for (const axis of ['x', 'y'] as const) {
    const end = axis === 'x' ? 'right' : 'bottom';
    const sorted = marks.slice().sort((a, b) => a[axis] - b[axis]);
    const minGap = axis === 'x' ? unit * 5 : unit * 1.9;
    const span = sorted.reduce((v, m) => Math.max(v, m[end]), -Infinity) - sorted[0][axis];
    const dense = axis === 'y' && marks.length > 240 && span > unit * 12;
    let edge = sorted[0][end];
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i][axis] - edge;
      const balance = 2 * Math.min(i, marks.length - i) / marks.length;
      if (gap >= minGap || (dense && gap > 0 && balance >= 0.45)) {
        const score = gap >= minGap ? 1 + gap / minGap : (0.5 + 0.5 * gap / minGap) * balance;
        if (score > best) {
          best = score;
          direction = axis;
          midpoint = edge + gap / 2;
          ordered = sorted;
          index = i;
        }
      }
      edge = Math.max(edge, sorted[i][end]);
    }
  }
  return index ? { direction, midpoint, first:ordered.slice(0, index), last:ordered.slice(index) } : null;
}

function suggest(marks: Mark[], area: Bounds, sizes: number[]) {
  if (!marks.length) return [];
  sizes.sort((a, b) => a - b);
  const unit = Math.max(2, Math.min(20, sizes[Math.floor(sizes.length * 0.7)] ?? 6));
  const pad = Math.max(2, Math.ceil(unit * 0.8));
  // Breadth-first and bounded, including for pathological evenly spaced dots.
  const pending = [{ marks, depth: 0, left:area.x, top:area.y, right:area.x + area.w, bottom:area.y + area.h }];
  const groups: typeof pending = [];
  while (pending.length) {
    const group = pending.shift()!;
    const cut = group.marks.length > 1 && group.depth < 10 && groups.length + pending.length + 1 < MAX_REGIONS
      ? split(group.marks, unit) : null;
    if (!cut) {
      groups.push(group);
      continue;
    }
    // Padding must not include the trailing halves of neighbouring lines.
    const { direction, midpoint, first, last } = cut;
    const depth = group.depth + 1;
    pending.push({ ...group, depth, marks:first, [direction === 'x' ? 'right' : 'bottom']:midpoint },
      { ...group, depth, marks:last, [direction === 'x' ? 'left' : 'top']:midpoint });
  }
  return groups.map(group => {
    let x = Infinity, y = Infinity, r = -Infinity, b = -Infinity, strokes = 0;
    for (const m of group.marks) {
      x = Math.min(x, m.x); y = Math.min(y, m.y);
      r = Math.max(r, m.right); b = Math.max(b, m.bottom);
      if (m.ink) strokes++;
    }
    x = Math.max(group.left, Math.floor(x) - pad);
    y = Math.max(group.top, Math.floor(y) - pad);
    const w = Math.min(group.right, Math.ceil(r) + pad) - x;
    const h = Math.min(group.bottom, Math.ceil(b) + pad) - y;
    const bbox: Region = [x, y, w, h];
    // Target ~1800 px on the long edge. Very large boards may require <1x.
    const scale = Math.min(16, 1800 / Math.max(w, h));
    return { bbox, scale, strokes, items: group.marks.length - strokes };
  }).sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0])
    .map((group, i) => ({ id: 'r' + (i + 1), ...group }));
}

export function overview(page: Page, area: Bounds) {
  const grid = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const marks: Mark[] = [], sizes: number[] = [];
  const cell = (v: number) => Math.max(0, Math.min(3, Math.floor(v * 4)));
  function mark(b: Bounds, ink: boolean, margin = 0) {
    grid[cell((b.y + b.h / 2 - area.y) / area.h)][cell((b.x + b.w / 2 - area.x) / area.w)]++;
    if (b.x > area.x + area.w || b.y > area.y + area.h || b.x + b.w < area.x || b.y + b.h < area.y) return;
    marks.push({ x:b.x - margin, y:b.y - margin, right:b.x + b.w + margin, bottom:b.y + b.h + margin, ink });
    if (ink) sizes.push(Math.max(b.w, b.h));
  }
  for (const item of page.items) {
    const margin = item.type === 'shape' ? (isLine(item) ? arrowSize(item.strokeWidth) : item.strokeWidth / 2) : 0;
    mark(itemBounds(item), false, margin);
  }
  const box = cachedStrokeBox(new GeometryCache());
  for (const stroke of page.strokes) {
    const b = box(stroke);
    if (b) mark(b, true);
  }
  return { counts: counts(page), centersByRow: grid, regions: suggest(marks, area, sizes) };
}
