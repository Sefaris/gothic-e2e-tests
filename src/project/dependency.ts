import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { packageRoot } from './skill.ts';

const dependency = '@sefaris/gothic-e2e-tests';

export async function runnerVersion(): Promise<string> {
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  return manifest.version;
}

/** An npx cache is temporary. A fresh project needs its own pinned runner. */
export async function installRunner(root: string) {
  const search = createRequire(join(root, 'package.json')).resolve.paths(dependency) ?? [];
  if (search.some((path) => existsSync(join(path, dependency, 'package.json')))) return;
  const npm = process.env.npm_execpath;
  const cli = npm && join(dirname(npm), 'npm-cli.js');
  const args = [
    'install',
    '--ignore-scripts',
    '--no-fund',
    '--no-audit',
    '--save-dev',
    dependency + '@' + (await runnerVersion()),
  ];
  if (cli && existsSync(cli)) {
    await promisify(execFile)(process.execPath, [cli, ...args], { cwd: root });
  } else if (process.platform === 'win32') {
    await promisify(execFile)('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd: root });
  } else await promisify(execFile)('npm', args, { cwd: root });
}
