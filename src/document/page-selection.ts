/** Existing current/all choices plus an explicit custom-range editor. */
export type ExportScope = boolean | 'custom';

/** Inclusive, one-based input; unique zero-based output in notebook order. */
export function parsePageSelection(input: string, pageCount: number): number[] {
  const invalid = () => new RangeError('Invalid page selection');
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || !input.trim()) throw invalid();
  const selected = new Set<number>();
  for (const part of input.split(',')) {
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
    for (let n = first; n <= last; n++) selected.add(n - 1);
  }
  return [...selected].sort((a, b) => a - b);
}
