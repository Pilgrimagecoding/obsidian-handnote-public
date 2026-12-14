import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bendConnector, connectorHandle, connectorPoints, isLine, arrowEnds, type Pt, type ShapeItem } from '../../src/document/items';
import { createDocument } from '../../src/document/model';
import { parseDocument, serializeDocument } from '../../src/document/codec';

for (const kind of ['arrow', 'line', 'elbow', 'curve'] as const) {
  test('connector midpoint survives save and reload: ' + kind, () => {
    const shape: ShapeItem = { type: 'shape', id: 'a', x: 0, y: 0, w: 80, h: 60, created: 1, kind,
      a: [0, 0], b: [80, 60], stroke: '#112233', strokeWidth: 2, fill: null, fillOpacity: 1, arrowStart: true };
    assert.ok(isLine(shape));
    assert.deepEqual(connectorHandle(shape), [40, 30]);
    for (const vfirst of [false, true]) {
      const doc = createDocument();
      doc.pages[0].items.push(bendConnector({ ...shape, vfirst }, [54, 10]));
      const read = parseDocument(serializeDocument(doc)).doc.pages[0].items[0];
      assert.ok(isLine(read));
      const expected: Pt = kind !== 'elbow' ? [54, 10] : vfirst ? [40, 10] : [54, 30];
      assert.deepEqual(connectorHandle(read), expected);
      assert.deepEqual(arrowEnds(read), arrowEnds(shape));
      if (kind === 'elbow') {
        const path = connectorPoints(read);
        assert.ok(path.slice(1).every(([x,y],i) => path[i][0] === x || path[i][1] === y));
      }
    }
  });
}
test('new shape and text fonts round-trip with sub-10 sizes', () => {
  const doc = createDocument();
  const base = { x: 5, y: 7, w: 98, h: 60, created: 0 };
  doc.pages[0].items.push(
    { ...base, type: 'shape', kind: 'rect', id: 's1', label: { text: 'Hello', font: 'kai', size: 7, color: '#111111' },
      stroke: '#111111', strokeWidth: 1, fill: null, fillOpacity: 1 },
    { ...base, type: 'text', id: 't1', size: 4, font: 'georgia', align: 'left', bold: false, italic: false, color:'#111111', autoWidth: false, text: 'Small' },
  );
  const [a,b] = parseDocument(serializeDocument(doc)).doc.pages[0].items;
  assert.ok(a.type === 'shape' && a.label?.font === 'kai' && a.label.size === 7);
  assert.ok(b.type === 'text' && b.font === 'georgia' && b.size === 4);
});
