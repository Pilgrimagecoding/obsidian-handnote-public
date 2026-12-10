// Derived from the approved beta.12 sources (ee2ebb0), with desktop click-to-type and
// incremental Markdown ink. Browser tests cover these paths, group anchors and iPad zoom.
// Intentional MD changes must explicitly update the baseline and its regression tests.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const baseline = {
  "src/inkmd/md-ink-layer.ts": "e3e5b047f04c6df971296b0a3ae564168ca825234b0aee9968ebe61126a2b86b",
  "src/inkmd/anchor.ts": "44f333d893004dfb9eb4ed3ec4c93ec6e0142663ce1a0cd860eee6392e0f686c",
  "src/input/input-router.ts": "1f474b5f1d1cdb2876ea9b62f6909adc49ea73f8407380a2ee7aca23a1bb4e84"
};
for (const [file, expected] of Object.entries(baseline)) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/^[ \t]*\/\/ MD_(?:EXPORT|DIAGNOSTICS)_EXTENSION_BEGIN\n[\s\S]*?^[ \t]*\/\/ MD_(?:EXPORT|DIAGNOSTICS)_EXTENSION_END\n/gm, '').replace(/\n{3,}/g, '\n\n');
  assert.equal(createHash('sha256').update(text).digest('hex'), expected, file + ' must match the public Markdown regression baseline');
  console.log('Public MD baseline verified:', file);
}
