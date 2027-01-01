import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { checkPublicDocs } from './check-docs.ts';
import { browserScript } from '../src/studio/html.ts';

const { values } = parseArgs({
  options: {
    'build-only': { type: 'boolean' },
    out: { type: 'string' },
  },
});
const run = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const src = join(root, 'src');
const out = resolve(values.out ?? join(root, 'dist'));
const native = join(root, 'native');
await mkdir(out, { recursive: true });
const folder = values['build-only'] ? join(out, 'runner') : await mkdtemp(join(out, 'gothic-e2e-'));
const require = createRequire(import.meta.url);

// Compile before packing. Node does not strip TypeScript inside node_modules.
await run(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    '--target',
    'ES2023',
    '--module',
    'NodeNext',
    '--types',
    'node',
    '--strict',
    '--noUncheckedIndexedAccess',
    '--exactOptionalPropertyTypes',
    '--erasableSyntaxOnly',
    '--rewriteRelativeImportExtensions',
    '--declaration',
    '--rootDir',
    src,
    '--outDir',
    folder,
    join(src, 'run.ts'),
  ],
  { cwd: root },
);
checkPublicDocs(folder);
const ui = join(folder, 'ui');
await mkdir(ui, { recursive: true });
await Promise.all([
  ...['LICENSE', 'README.md', 'CHANGELOG.md', 'docs', 'skills'].map((name) =>
    cp(join(root, name), join(folder, name), { recursive: true }),
  ),
  cp(join(src, 'offline', 'inspect.py'), join(folder, 'offline', 'inspect.py')),
  cp(join(src, 'offline', 'requirements.txt'), join(folder, 'offline', 'requirements.txt')),
  ...['index.html', 'style.css'].map((name) => cp(join(src, 'ui', name), join(ui, name))),
  ...(['panel', 'settings', 'live', 'detail'] as const).map(async (name) =>
    writeFile(join(ui, name + '.js'), await browserScript(name)),
  ),
]);

const { name, version, description, license, engines, repository, homepage, bugs, keywords } =
  JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const pkg = {
  name,
  version: process.env.GOTHIC_RELEASE_VERSION || version,
  ...(process.env.GOTHIC_RELEASE_VERSION && { releaseCommit: process.env.GITHUB_SHA }),
  repository,
  homepage,
  bugs,
  keywords,
  description,
  license,
  engines,
  type: 'module',
  os: ['win32', 'linux'],
  bin: { 'gothic-test': './run.js' },
  exports: {
    '.': { types: './index.d.ts', import: './index.js' },
    './cli': { types: './cli.d.ts', import: './cli.js' },
  },
};
await writeFile(join(folder, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

if (!values['build-only']) {
  const npm = process.env.npm_execpath;
  if (!npm) throw Error('Use npm run pack:tests');
  await Promise.all(
    ['GothicDesktop.exe', 'GothicTestStudio.exe'].map((name) =>
      cp(join(native, name), join(folder, name)),
    ),
  );
  const { stdout } = await run(
    process.execPath,
    [npm, 'pack', '--ignore-scripts', '--pack-destination', out],
    { cwd: folder },
  );
  console.log(stdout.trim());
} else console.log(folder);
