import assert from 'node:assert/strict';
import test from 'node:test';
import { planRelease, publishedVersions } from '../scripts/release-version.ts';

const commit = 'a'.repeat(40);
const name = '@sefaris/gothic-e2e-tests';

test('a new npm package starts at the tracked version', async () => {
  const versions = await publishedVersions(name, async (url) => {
    assert.equal(url, 'https://registry.npmjs.org/@sefaris%2fgothic-e2e-tests');
    return new Response(null, { status: 404 });
  });
  assert.deepEqual(planRelease('0.1.0', commit, versions), { version: '0.1.0', published: false });
});

test('release versions advance numerically, independent of registry order and prereleases', async () => {
  const versions = await publishedVersions(name, async () =>
    Response.json({
      name,
      versions: { '0.10.11': {}, '0.10.9': {}, '0.9.20': {}, '1.0.0-rc.1': {} },
    }),
  );
  assert.equal(planRelease('0.1.0', commit, versions).version, '0.10.12');
  assert.equal(planRelease('0.11.0', commit, versions).version, '0.11.0');
  assert.equal(planRelease('1.0.0', commit, versions).version, '1.0.0');
  assert.equal(planRelease('0.10.15', commit, versions).version, '0.10.15');
});

test('rerunning an older published commit never advances latest', () => {
  for (const metadata of [{ releaseCommit: commit }, { gitHead: commit }]) {
    const versions = { '1.0.0': {}, '0.1.1': metadata };
    assert.deepEqual(planRelease('0.1.0', commit, versions), { version: '0.1.1', published: true });
  }
});

test('invalid inputs and registry failures cannot start a publication', async () => {
  assert.throws(() => planRelease('1.2.3-beta', commit, {}), /stable version/);
  assert.throws(() => planRelease('1.2.3', '', {}), /commit/);
  await assert.rejects(
    publishedVersions(name, async () => new Response(null, { status: 503 })),
    /503/,
  );
  await assert.rejects(
    publishedVersions(name, async () => Response.json({ name })),
    /metadata/,
  );
  await assert.rejects(
    publishedVersions(name, async () => Response.json({ name: 'other', versions: {} })),
    /metadata/,
  );
});
