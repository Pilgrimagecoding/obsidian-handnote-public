import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePageSelection } from '../../src/document/page-selection';
import { documentMenuActions } from '../../src/ui/document-actions';
import { setLanguage } from '../../src/ui/i18n';
import { clipboardImageLayout, pagesToClipboardPng } from '../../src/rendering/clipboard-export';
import { writePngToClipboard } from '../../src/utils/clipboard';

test('custom export accepts closed, open and disjoint inclusive page ranges', () => {
  for (const [input, expected] of [
    ['５—６，１、３–４,5-', [0, 2, 3, 4, 5, 6, 7]],
    ['1-4', [0, 1, 2, 3]],
    ['1-2,5-6', [0, 1, 4, 5]],
    ['-5', [0, 1, 2, 3, 4]],
    ['5-', [4, 5, 6, 7]],
    ['8', [7]],
    [' 6, 1 - 2, 2, 5-6 ', [0, 1, 4, 5]],
    ['1-1,8-8', [0, 7]],
    ['-1,8-', [0, 7]],
  ] as const) assert.deepEqual(parsePageSelection(input, 8), expected, input);
  assert.deepEqual(parsePageSelection('1-', 1), [0]);
});

test('custom export rejects malformed, reversed and out-of-bounds ranges without truncation', () => {
  for (const input of ['', ' ', '-', ',', '1,', ',1', '1,,2', '0', '-0', '0-5', '9', '-9', '9-',
    '4-2', '2-9', '2--4', '1-2-3', '1.5', '+1', '2e0', '1 2', 'one', '1;2', 'Infinity',
    '999999999999999999999999', '1-999999999999999999999999']) {
    assert.throws(() => parsePageSelection(input, 8), RangeError, input);
  }
  for (const count of [0, -1, 1.5, Infinity, NaN]) assert.throws(() => parsePageSelection('1', count), RangeError);
});

test('PNG, SVG and PDF menus expose current, all and custom scopes and translate live', () => {
  const calls: unknown[] = [];
  setLanguage('en');
  const actions = documentMenuActions((action, scope) => calls.push([action, scope]));
  for (const action of actions.slice(0, 3)) {
    assert.deepEqual(action.children?.map(child => child.label), ['Current page', 'Entire note', 'Custom pages…']);
    for (const child of action.children!) child.run();
  }
  assert.deepEqual(calls, ['png', 'svg', 'pdf'].flatMap(format => [false, true, 'custom'].map(scope => [format, scope])));
  setLanguage('zh');
  assert.equal(actions[0].children?.[2].label, '自定义页码…');
  setLanguage('en');
});

test('clipboard composition bounds total pixel area and sides, not just individual pages', () => {
  for (const boxes of [
    [{ w: 595, h: 842 }],
    [{ w: 595, h: 842 }, { w: 842, h: 595 }],
    Array.from({ length: 100 }, () => ({ w: 595, h: 842 })),
    [{ w: 300000, h: 100 }],
  ]) {
    const layout = clipboardImageLayout(boxes);
    assert.ok(layout.width > 0 && layout.height > 0);
    assert.ok(layout.width <= 8192 && layout.height <= 8192);
    assert.ok(layout.width * layout.height <= 16_000_000);
    assert.ok(layout.scale <= 300 / 72);
  }
  for (const boxes of [[], [{ w: 0, h: 100 }], [{ w: 100, h: NaN }]]) {
    assert.throws(() => clipboardImageLayout(boxes));
  }
});

test('cancelled clipboard rendering fails before allocating a canvas', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(pagesToClipboardPng([{} as never], controller.signal), { name: 'AbortError' });
});

/** Node has no window and may provide a read-only navigator; restore both after each test. */
async function clipboardEnvironment(item: unknown, clipboard: unknown, run: () => Promise<void>) {
  const saved = ['window', 'navigator'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { ClipboardItem: item } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } });
  try { await run(); }
  finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('clipboard write starts in the click task before asynchronous image rendering', async () => {
  let written = false, rendered = false;
  const blob = new Blob(['png'], { type: 'image/png' });
  class Item { constructor(public data: Record<string, Promise<Blob>>) {} }
  await clipboardEnvironment(Item, { write: async ([item]: Item[]) => {
    assert.equal(rendered, false);
    written = true;
    assert.equal(await item.data['image/png'], blob);
  } }, async () => {
    const promise = writePngToClipboard(async () => { rendered = true; return blob; });
    assert.equal(written, true, 'no await before invoking clipboard.write');
    await promise;
  });
});

test('clipboard unsupported and denied errors propagate without a file or text fallback', async () => {
  let renders = 0;
  await clipboardEnvironment(undefined, undefined, async () => {
    await assert.rejects(writePngToClipboard(async () => { renders++; return new Blob(); }), /Clipboard unavailable/);
    assert.equal(renders, 0);
  });
  class Item { constructor(_data: unknown) {} }
  await clipboardEnvironment(Item, { write: async () => { throw new Error('Permission denied'); } }, async () => {
    await assert.rejects(writePngToClipboard(async () => new Blob()), /Permission denied/);
  });
});
