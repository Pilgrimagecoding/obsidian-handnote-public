import { PDFDocument } from 'pdf-lib';

export const tests = [];
const t = (name, fn) => tests.push({ name, fn, isolatedContext: true });

async function open(page, base) {
  await page.goto(`${base}/experiments/ink-lab/index.html?fresh&lang=en`);
  await page.waitForFunction(() => window.__hn?.editor);
  await page.evaluate(() => {
    const h = window.__hn, doc = structuredClone(h.editor.getDocument()), template = doc.pages[0];
    const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#888888', '#000000'];
    doc.pages = colors.map((paper, i) => ({
      ...structuredClone(template), id: `export-${i}`, width: i % 2 ? 160 : 120, height: i % 2 ? 120 : 160,
      background: { ...template.background, kind: 'blank', paper }, strokes: [], items: [],
    }));
    h.editor.setDocument(doc);
    window.__exportFixture = structuredClone(doc);
    window.__saved = []; window.__notices = []; window.__saveCalls = 0;
    window.showSaveFilePicker = async () => {
      window.__saveCalls++;
      return { createWritable: async () => ({
        write: async file => window.__saved.push({ name: file.name, type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) }),
        close: async () => {}, abort: async () => {},
      }) };
    };
  });
}

async function select(page, format, range) {
  await page.evaluate(format => window.__hn.openDocumentExport(format, 'custom'), format);
  await page.getByRole('textbox', { name: 'Page range', exact: true }).fill(range);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: 'Copy to clipboard', exact: true }).waitFor();
}

async function save(page) {
  await page.getByRole('button', { name: 'Save to device…', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.test-modal'));
  return page.evaluate(() => window.__saved.at(-1));
}

// Keep system clipboard contents private. Test real ClipboardItems and PNG bytes
// with an isolated destination, including browsers without clipboard-read permission.
async function mockClipboard(page) {
  await page.evaluate(() => {
    let entries = [];
    const target = {
      async write(items) {
        if (window.__denyCopy) throw new DOMException('Permission denied', 'NotAllowedError');
        await items[0].getType('image/png');
        entries = items;
      },
      async read() { return entries; },
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: target });
  });
}

function zipNames(bytes) {
  const buffer = Buffer.from(bytes), names = [];
  for (let at = 0; at + 46 <= buffer.length; at++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) continue;
    const length = buffer.readUInt16LE(at + 28);
    names.push(buffer.subarray(at + 46, at + 46 + length).toString('utf8'));
    at += 45 + length + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return names;
}

t('custom export: menu, range validation and all requested expressions produce the correct PNG pages', async ({ page, base, assert, shot }) => {
  await open(page, base);
  await page.locator('.hn-more-btn').click();
  const row = page.locator('.hn-list-row').filter({ hasText: 'Export as PNG' });
  await row.click();
  const choices = page.locator('.hn-export-choices').filter({ has: row });
  await choices.getByText('Custom pages…', { exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Page range', exact: true });
  const start = page.getByRole('button', { name: 'Export', exact: true });
  assert(await input.isVisible(), 'Custom pages opens the text field from the real More menu');
  assert(await start.isDisabled(), 'no export before entering pages');
  for (const invalid of ['9', '4-2', '1,,2', '0']) {
    await input.fill(invalid);
    assert(await start.isDisabled() && await input.getAttribute('aria-invalid') === 'true', `${invalid} rejected`);
  }
  await input.fill('1-4');
  await shot('custom-export-page-range');
  await start.click();
  await page.getByRole('button', { name: 'Save to device…', exact: true }).waitFor();
  let file = await save(page);
  assert(zipNames(file.bytes).join('|') === [1, 2, 3, 4].map(n => `Export test p000${n}.png`).join('|'), '1-4 exports four inclusive pages');
  for (const [range, numbers] of [
    ['1-2,5-6,2', [1, 2, 5, 6]], ['-5', [1, 2, 3, 4, 5]], ['5-', [5, 6, 7, 8]], ['8', [8]],
  ]) {
    await select(page, 'png', range);
    file = await save(page);
    if (numbers.length === 1) assert(file.name === 'Export test p8.png' && file.type === 'image/png', '8 exports a single PNG, not a ZIP');
    else assert(zipNames(file.bytes).join('|') === numbers.map(n => `Export test p000${n}.png`).join('|'), `${range}: original page numbers, no duplicates`);
  }
});

t('custom export: SVG archives and PDF files use only the selected pages', async ({ page, base, assert }) => {
  await open(page, base);
  await select(page, 'svg', '6,1-2,5-6');
  const svg = await save(page);
  assert(zipNames(svg.bytes).join('|') === [1, 2, 5, 6].map(n => `Export test p000${n}.svg`).join('|'), 'SVG filenames preserve page numbers in notebook order');
  await select(page, 'pdf', '1-2,5-6');
  const pdf = await save(page);
  const loaded = await PDFDocument.load(Uint8Array.from(pdf.bytes));
  assert(loaded.getPageCount() === 4, 'PDF contains four pages, not the current page or entire notebook');
  assert(loaded.getPages().map(p => Math.round(p.getWidth())).join(',') === '120,160,120,160', 'selected PDF page sizes and ordering retained');
  await select(page, 'pdf', '8');
  const single = await save(page);
  assert((await PDFDocument.load(Uint8Array.from(single.bytes))).getPageCount() === 1, 'single-page custom PDF');
});

t('custom export: PNG, SVG and PDF copy a real PNG to the clipboard without saving', async ({ page, base, assert, shot }) => {
  await open(page, base);
  await mockClipboard(page);
  for (const format of ['png', 'svg', 'pdf']) {
    await page.evaluate(() => window.__hn.editor.setDocument(structuredClone(window.__exportFixture)));
    await select(page, format, '2,5');
    if (format === 'png') await shot('custom-export-ready');
    // Copy must use the export snapshot even when the open note has changed.
    await page.evaluate(() => {
      for (const p of window.__hn.editor.getDocument().pages) p.background.paper = '#000000';
      window.__beforeCopy = window.__hn.serialize();
    });
    await page.getByRole('button', { name: 'Copy to clipboard', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.test-modal'));
    const result = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const blob = await item.getType('image/png'), bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0); bitmap.close();
      const pixel = fraction => Array.from(ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height * fraction), 1, 1).data);
      const result = { type: blob.type, width: canvas.width, height: canvas.height, top: pixel(0.25), bottom: pixel(0.75),
        saveCalls: window.__saveCalls, unchanged: window.__beforeCopy === window.__hn.serialize(), notices: window.__notices };
      canvas.width = canvas.height = 0;
      return result;
    });
    assert(result.type === 'image/png' && Math.abs(result.height / result.width - 1.75) < 0.01, `${format}: mixed-size pages stacked into one image`);
    assert(result.top.join(',') === '0,255,0,255' && result.bottom.join(',') === '255,0,255,255', `${format}: only pages 2 and 5, correct order and snapshot colors`);
    assert(result.saveCalls === 0 && result.unchanged, `${format}: no file picker and no document edits`);
    assert(result.notices.includes('Image copied to clipboard.'), `${format}: success reported after writing`);
  }
  // The existing current-page route also gets clipboard support.
  await page.evaluate(() => window.__hn.openDocumentExport('png', false));
  await page.getByRole('button', { name: 'Copy to clipboard', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.test-modal'));
  assert(await page.evaluate(() => window.__saveCalls === 0), 'current-page clipboard route never saves a file');
});

t('custom export: a denied clipboard write keeps the export ready for retry', async ({ page, base, assert }) => {
  await open(page, base);
  await mockClipboard(page);
  await select(page, 'png', '8');
  await page.evaluate(() => { window.__denyCopy = true; });
  const copy = page.getByRole('button', { name: 'Copy to clipboard', exact: true });
  await copy.click();
  await page.waitForFunction(() => window.__notices.some(n => n.startsWith('Could not copy image:')));
  assert(await copy.isEnabled() && await page.locator('.test-modal').count() === 1, 'denial keeps the export and re-enables copy');
  assert(await page.evaluate(() => window.__saveCalls === 0 && !window.__notices.includes('Image copied to clipboard.')), 'failure neither saves nor claims success');
  await page.evaluate(() => { window.__denyCopy = false; });
  await copy.click();
  await page.waitForFunction(() => !document.querySelector('.test-modal'));
  assert(await page.evaluate(() => window.__notices.includes('Image copied to clipboard.') && window.__saveCalls === 0), 'retry succeeds without saving');
});

t('custom export: Chinese keyboard, direct PNG and bounded canvas on a long selection', async ({ page, base, assert }) => {
  await open(page, base);
  await mockClipboard(page);
  await page.evaluate(() => {
    const doc = window.__hn.editor.getDocument();
    for (const p of doc.pages) { p.width = 595; p.height = 842; }
    window.__hn.setLanguage('zh');
    window.__hn.openDocumentExport('pdf', 'custom');
  });
  const input = page.getByRole('textbox', {name:'页面范围'});
  await input.fill('８，１—５、４－７');
  assert(await page.getByText('已选择 8 页。').isVisible(), 'full-width numbers and separators');
  await page.getByRole('button', {name:'复制为 PNG'}).click();
  await page.waitForFunction(() => !document.querySelector('.test-modal'));
  const result = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const data = await item.getType('image/png');
    const bmp = await createImageBitmap(data);
    const value = [bmp.width, bmp.height, window.__saveCalls];
    bmp.close();
    return value;
  });
  assert(result[0] > 700 && result[1] === 8192 && !result[2], 'clipboard bypasses file saving and caps height');
});

t('custom export: missing background identifies the original page', async ({ page, base, assert }) => {
  await open(page, base);
  await page.evaluate(() => {
    window.__hn.editor.getDocument().pages[6].doc = {src:'missing-underlay', n:1};
    window.__hn.openDocumentExport('pdf','custom');
  });
  await page.getByRole('textbox', {name:'Page range'}).fill('2,7');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.test-modal')?.textContent.includes('page 7'));
  assert(await page.evaluate(() => !window.__saveCalls), 'failed export does not write a file');
});
