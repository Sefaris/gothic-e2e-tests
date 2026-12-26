import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { discover } from '../src/execution/discovery.ts';
import { runSuite } from '../src/execution/suite.ts';
import { languages, messages } from '../src/i18n/index.ts';
import {
  systemLanguage,
  resolveGameEncoding,
  resolveGameLanguage,
  bridgeLanguage,
} from '../src/i18n/game.ts';
import { html } from '../src/studio/html.ts';
import { validate } from '../src/project/settings.ts';

async function fixture(t, body, grep = '') {
  const folder = await mkdtemp(join(tmpdir(), 'e2e-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const api = new URL('../src/index.ts', import.meta.url).href;
  await writeFile(
    join(folder, 'nested.spec.ts'),
    `
    import { test, describe, it } from '${api}';
    export const log: string[] = [];
    test.beforeAll(({total}) => { log.push('file ' + total); });
    test.beforeEach(async ({game}) => { log.push('setup'); await game.load(); });
    test.afterEach(() => { log.push('cleanup'); });
    test.afterAll(() => { log.push('end'); });
    ${body}`,
  );
  const [suite] = await discover(folder, grep);
  const { log } = await import(suite.url);
  const report = { tests: [], total: suite.specs.length, language: 'en', gameLanguage: 'de' };
  await runSuite(
    suite.specs,
    report,
    {
      folder,
      url: suite.url,
      hooks: suite.hooks,
      screenshots: 'off',
      logger: { log() {}, error() {} },
    },
    async () => ({ request: async () => ({ world: 'TEST' }), close: async () => {} }),
  );
  return { log, report, suite };
}

const grouped = `
  describe('Outer', () => {
    test.beforeAll(({total}) => { log.push('outer ' + total); });
    test.afterAll(() => { log.push('done'); });
    test.beforeEach(() => { log.push('enter'); });
    test.afterEach(() => { log.push('leave'); });
    test.describe('Inner', () => {
      test.beforeEach(() => { log.push('inner'); });
      test.afterEach(() => { log.push('exit'); });
      it('initial', ({text}) => { log.push(text({en:'one', pl:'jeden', de:'eins', ru:'один'})); });
    });
    test('initial', () => { log.push('two'); });
  });
  test('initial', () => { log.push('three'); });`;

test('nested groups share setup and unwind inside out without affecting siblings', async (t) => {
  const { log, report } = await fixture(t, grouped);
  assert.deepEqual(log, [
    'file 3',
    'outer 2',
    'setup',
    'enter',
    'inner',
    'eins',
    'exit',
    'leave',
    'cleanup',
    'setup',
    'enter',
    'two',
    'leave',
    'cleanup',
    'done',
    'setup',
    'three',
    'cleanup',
    'end',
  ]);
  assert.deepEqual(
    report.tests.map((t) => t.name),
    ['Outer › Inner › initial', 'Outer › initial', 'initial'],
  );
});

test('filter scopes hooks and keeps the test declaration line', async (t) => {
  const { log, suite } = await fixture(t, grouped, 'Outer › Inner');
  assert.deepEqual(log, [
    'file 1',
    'outer 1',
    'setup',
    'enter',
    'inner',
    'eins',
    'exit',
    'leave',
    'cleanup',
    'done',
    'end',
  ]);
  assert.match(suite.source[suite.specs[0].line - 1], /it\('initial'/);
});

test('failed setup still tears down its group and allows siblings', async (t) => {
  const { log, report } = await fixture(
    t,
    `
    describe('Broken', () => {
      test.beforeAll(() => {throw Error('setup failed');});
      test.afterAll(() => {log.push('recover');});
      it('skipped', () => {log.push('unexpected');});
    });
    it('sibling', () => {log.push('sibling');});`,
  );
  assert.deepEqual(log, ['file 2', 'recover', 'setup', 'sibling', 'cleanup', 'end']);
  assert.equal(report.tests[0].name, 'Broken › beforeAll');
  assert.equal(report.tests[1].status, 'passed');
});

test('group definitions reject duplicates and asynchronous callbacks', async (t) => {
  await assert.rejects(fixture(t, "describe('x', async () => {});"), /synchronous/);
  await assert.rejects(
    fixture(t, "describe('x', () => {it('y', () => {}); test('y', () => {});});"),
    /unique/,
  );
});

test('all four catalogs render as self-contained executable offline pages', async () => {
  for (const language of languages) {
    const t = messages(language);
    assert.deepEqual(Object.keys(t).sort(), Object.keys(messages('en')).sort());
    assert.ok(Object.values(t).every((s) => s.trim()));
    const page = await html({ language });
    assert.ok(page.includes('<html lang="' + language + '">'));
    assert.ok(page.includes('>' + t.summary + '<'));
    assert.doesNotMatch(page, /\{\{\w+\}\}/);
    new Script(page.split('<script>')[1].split('</script>')[0]);
  }
  assert.throws(() => validate({ language: 'xx' }));
  assert.throws(() => validate({ gameLanguage: 'xx' }));
  assert.equal(validate({ language: 'pl', gameLanguage: 'ru' }).gameLanguage, 'ru');
});

test('game encoding can override the Union locale, including BOM-prefixed INI files', async (t) => {
  const game = await mkdtemp(join(tmpdir(), 'ini-'));
  t.after(() => rm(game, { recursive: true, force: true }));
  await mkdir(join(game, 'System'));
  for (const encoding of ['utf8', 'utf16le']) {
    await writeFile(
      join(game, 'System', 'SystemPack.ini'),
      '\uFEFF[CORE]\r\nLanguage = "pl_PL" ; comment',
      encoding,
    );
    assert.equal(await resolveGameLanguage(game), 'pl');
    assert.equal(await resolveGameLanguage(game, 'en'), 'en');
  }
  assert.equal(resolveGameEncoding('pl'), 'windows-1250');
  assert.equal(resolveGameEncoding('ru'), 'windows-1251');
  assert.equal(resolveGameEncoding('de'), 'windows-1252');
  assert.equal(resolveGameEncoding('en', 'windows-1250'), 'windows-1250');
  assert.equal(bridgeLanguage('en', 'windows-1250'), 'pl');
  assert.equal(bridgeLanguage('de', 'auto'), 'de');
});

test('a single translated New Balance script archive takes precedence over the base locale in auto mode', async (t) => {
  const game = await mkdtemp(join(tmpdir(), 'nb-lang-'));
  t.after(() => rm(game, { recursive: true, force: true }));
  const data = join(game, 'Data');
  await mkdir(join(game, 'System'));
  await mkdir(data);
  await writeFile(join(game, 'System', 'SystemPack.ini'), '[CORE]\nLanguage = RUS');
  await writeFile(join(data, 'AB_Scripts_pl.vdf'), 'translation');
  assert.equal(await resolveGameLanguage(game), 'ru');
  await writeFile(join(data, 'AB_Scripts.vdf'), 'base');
  assert.equal(await resolveGameLanguage(game), 'pl');
  assert.equal(await resolveGameLanguage(game, 'de'), 'de');
  await writeFile(join(data, 'AB_Scripts_en.vdf'), 'another');
  assert.equal(await resolveGameLanguage(game), 'ru');
});

test('detects only the Core language, leaving unknown code pages automatic', () => {
  for (const [tag, lang] of Object.entries({
    ENG: 'en',
    GER: 'de',
    DEU: 'de',
    POL: 'pl',
    RUS: 'ru',
    other: 'auto',
  }))
    assert.equal(
      systemLanguage('[Other]\nLanguage=pl\n[CORE]\nLanguage = ' + tag + ' ; comment'),
      lang,
    );
  assert.equal(systemLanguage('[Other]\nLanguage=pl'), 'auto');
});
