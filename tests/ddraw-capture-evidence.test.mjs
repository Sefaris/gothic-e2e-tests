import test from 'node:test';
import assert from 'node:assert/strict';
import { png, captureAssessment } from '../src/transport/png.ts';

test('scoped diagnostics preserve raw pixels and expose explicit provenance; no general flat-frame heuristic', () => {
  const pixels = Buffer.from([12, 13, 40, 255, 12, 13, 40, 0]);
  const base = { width: 2, height: 1 };
  const normal = png(base, pixels);
  assert.equal(captureAssessment(normal), undefined);
  for (const assessment of ['problematic-ddraw-world', 'unknown-ddraw']) {
    const diagnostic = png({ ...base, captureAssessment: assessment }, pixels);
    assert.equal(captureAssessment(diagnostic), assessment);
    assert.ok(diagnostic.includes(Buffer.from(assessment)));
    const idat = (image) => {
      const offset = image.indexOf('IDAT');
      return image.subarray(offset, offset + 8 + image.readUInt32BE(offset - 4));
    };
    assert.deepEqual(idat(diagnostic), idat(normal));
  }
  assert.throws(
    () => png({ ...base, captureAssessment: 'success' }, pixels),
    /Invalid screenshot assessment/,
  );
});
