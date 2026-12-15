// Public Markdown baseline with native item adoption and shared text options.
// Live editor regressions are covered in tools/headless/editor.test.mjs.
// Plain Markdown tests cover zoom handoff, reading gestures and keyboard dismissal.
// Markdown pinch tests cover scroll rounding at high zoom.
// Intentional MD changes must explicitly update the baseline and its regression tests.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const baseline = {
  "src/inkmd/md-ink-layer.ts": "f432cb5e8768bf5d4a8a96a1306c063a20fe6046ad2f2c3cfe4aa8ab26b5cab5",
  "src/inkmd/markdown-zoom.ts": "a1c4ed2e67f2c47a760e6c2997b8b06a19a01880e97ed40e8508fbd824144571",
  "src/inkmd/anchor.ts": "44f333d893004dfb9eb4ed3ec4c93ec6e0142663ce1a0cd860eee6392e0f686c",
  "src/input/input-router.ts": "1f474b5f1d1cdb2876ea9b62f6909adc49ea73f8407380a2ee7aca23a1bb4e84"
};
for (const [file, expected] of Object.entries(baseline)) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/^[ \t]*\/\/ MD_(?:EXPORT|DIAGNOSTICS)_EXTENSION_BEGIN\n[\s\S]*?^[ \t]*\/\/ MD_(?:EXPORT|DIAGNOSTICS)_EXTENSION_END\n/gm, '').replace(/\n{3,}/g, '\n\n');
  assert.equal(createHash('sha256').update(text).digest('hex'), expected, file + ' must match the tested Public Markdown baseline');
  console.log('Public MD baseline verified:', file);
}
