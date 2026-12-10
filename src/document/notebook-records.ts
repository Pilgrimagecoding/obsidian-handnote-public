/** HandNote writes one record per line. Keep stroke arrays as ranges into the source
 * until validation consumes them. A dense note can otherwise have two complete
 * representations of every point in memory while it opens. */
export class StrokeRecords {
  constructor(private text: string, private start: number, private end: number) {}

  *[Symbol.iterator](): Generator<unknown> {
    let start = this.start;
    while (start < this.end) {
      // Parse a bounded batch of complete records. This amortizes the parser
      // setup without retaining an entire dense page of raw coordinate arrays.
      const newline = this.text.indexOf('\n', Math.min(start + 64 * 1024, this.end - 1));
      let last = newline;
      if (this.text.charCodeAt(last - 1) === 13) last--;
      const more = newline + 1 < this.end;
      if (more !== (this.text[last - 1] === ',')) throw new SyntaxError('Invalid stroke separator');
      const batch: unknown[] = JSON.parse('[' + this.text.slice(start, more ? last - 1 : last) + ']');
      yield* batch;
      start = newline + 1;
    }
  }
}

/** Read the canonical layout only. All other JSON layouts use the regular parser.
 * The outer JSON is still checked by JSON.parse, as is each individual stroke. */
export function readNotebookRecords(text: string): Record<string, unknown> | null {
  if (!text.startsWith('{"format":"obsidian-handnote",') || !/\r?\n"pages":\[\r?\n/.test(text)) return null;
  const open = /,"strokes":\[\r?\n/g;
  const parts: string[] = [];
  const records: StrokeRecords[] = [];
  let last = 0;
  for (let match = open.exec(text); match; match = open.exec(text)) {
    const start = open.lastIndex;
    const close = text.indexOf('\n]', start - 1);
    if (close < 0) return null;
    parts.push(text.slice(last, match.index), ',"strokes":', String(records.length));
    records.push(new StrokeRecords(text, start, close + 1));
    last = close + 2;
    open.lastIndex = last;
  }
  if (!records.length) return null;
  parts.push(text.slice(last));
  const raw = JSON.parse(parts.join('')) as Record<string, unknown>;
  if (!Array.isArray(raw.pages) || raw.pages.length !== records.length ||
      !raw.pages.every((page, i) => page?.strokes === i)) return null;
  raw.pages.forEach((page, i) => { page.strokes = records[i]; });
  return raw;
}
