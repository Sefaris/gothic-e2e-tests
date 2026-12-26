import { installSkill, setupAgent } from './skill.ts';
import { runnerVersion } from './dependency.ts';
import { appendFile, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { configName, exampleName, standard } from './settings.ts';

export async function initProject(root: string, settings = standard) {
  const file = join(root, 'package.json');
  const pkg = existsSync(file)
    ? JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    : { name: 'gothic-tests', private: true, type: 'module' };
  pkg.scripts ??= {};
  const commands = {
    'tests:studio': 'gothic-test studio',
    'tests:run': 'gothic-test test',
    'tests:list': 'gothic-test list',
    'tests:bridge': 'gothic-test install-bridge',
    'tests:live': 'gothic-test live',
    'tests:agent': 'gothic-test update-agent',
  };
  for (const [name, command] of Object.entries(commands)) {
    if (pkg.scripts[name] && pkg.scripts[name] !== command)
      throw Error('A different script already exists: ' + name);
  }
  Object.assign(pkg.scripts, commands);
  const runner = '@sefaris/gothic-e2e-tests';
  if (!pkg.dependencies?.[runner] && !pkg.devDependencies?.[runner]) {
    pkg.devDependencies ??= {};
    pkg.devDependencies[runner] = await runnerVersion();
  }
  const tests = join(root, 'tests');
  const config = join(root, configName);
  const ignore = join(root, '.gitignore');
  const existing = existsSync(ignore) ? await readFile(ignore, 'utf8') : '';
  const rules = existing.split(/\r?\n/);
  const missing = [configName, 'gothic-results/', 'node_modules/'].filter(
    (rule) => !rules.includes(rule),
  );
  if (missing.length)
    await appendFile(
      ignore,
      (existing && !existing.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n',
    );
  const example = join(root, exampleName);
  if (!existsSync(example))
    await writeFile(example, JSON.stringify(standard, null, 2) + '\n', { flag: 'wx' });
  if (!existsSync(config))
    await writeFile(config, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' });
  if (!existsSync(tests)) {
    await mkdir(tests);
    if (pkg.type !== 'module') {
      await writeFile(join(tests, 'package.json'), '{"private":true,"type":"module"}\n', {
        flag: 'wx',
      });
    }
    await writeFile(
      join(tests, 'hero.spec.ts'),
      `import { beforeEach, describe, expect, test } from '@sefaris/gothic-e2e-tests';

describe('Saved game', () => {
  beforeEach(async ({ game }) => { await game.load(); });

  test('the hero is alive', async ({ game }) => {
    await expect(game.locator('hero.hp')).toBeGreaterThan(0);
  });
});
`,
      { flag: 'wx' },
    );
  }
  await installSkill(root);
  await setupAgent(root);
  await writeFile(file, JSON.stringify(pkg, null, 2) + '\n');
}
