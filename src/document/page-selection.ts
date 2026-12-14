/** Existing current/all choices plus an explicit custom-range editor. */
export type ExportScope = boolean | 'custom';

/** Inclusive, one-based input; unique zero-based output in notebook order. */
export function parsePageSelection(input: string, pageCount: number): number[] {
  const invalid = () => new RangeError('Invalid page selection');
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || !input.trim()) throw invalid();
  // Chinese keyboards and iOS smart punctuation often produce full-width digits and dashes.
  const normalized = input.replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10))
    .replace(/[，、]/g, ',').replace(/[‐‑‒–—−－]/g, '-');
  const ranges: [number, number][] = [];
  for (const part of normalized.split(',')) {
    const token = part.trim();
    let first: number, last: number;
    if (/^\d+$/.test(token)) first = last = Number(token);
    else {
      const range = /^(\d*)\s*-\s*(\d*)$/.exec(token);
      if (!range || !(range[1] || range[2])) throw invalid();
      first = range[1] ? Number(range[1]) : 1;
      last = range[2] ? Number(range[2]) : pageCount;
    }
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
      first < 1 || last > pageCount || first > last) throw invalid();
    ranges.push([first, last]);
  }
  // Walk overlapping ranges only once, even for repeated open-ended selections.
  const selected: number[] = [];
  for (const [first, last] of ranges.sort((a, b) => a[0] - b[0])) {
    const start = Math.max(first - 1, selected.length ? selected[selected.length - 1] + 1 : 0);
    for (let n = start; n < last; n++) selected.push(n);
  }
  return selected;
}
