// Public Markdown baseline with native item adoption and shared text options.
// Live editor regressions are covered in tools/headless/editor.test.mjs.
// Intentional MD changes must explicitly update the baseline and its regression tests.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const baseline = {
  "src/inkmd/md-ink-layer.ts": "d945e12216b4ba0c318f912399bff24fd9052c338255e55a608dcd572b2969cc",
  "src/inkmd/anchor.ts": "44f333d893004dfb9eb4ed3ec4c93ec6e0142663ce1a0cd860eee6392e0f686c",
  "src/input/input-router.ts": "1f474b5f1d1cdb2876ea9b62f6909adc49ea73f8407380a2ee7aca23a1bb4e84"
};
for (const [file, expected] of Object.entries(baseline)) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/^[ \t]*\/\/ MD_(?:EXPORT|DIAGNOSTICS)_EXTENSION_BEGIN\n[\s\S]*?^[ \t]*\/\/ MD_(?:EXPORT|DIAGNOSTICS)_EXTENSION_END\n/gm, '').replace(/\n{3,}/g, '\n\n');
  assert.equal(createHash('sha256').update(text).digest('hex'), expected, file + ' must match public 0.12.3');
  console.log('Public MD baseline verified:', file);
}
