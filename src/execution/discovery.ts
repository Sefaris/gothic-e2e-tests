import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases, hooks } from '../index.ts';
import { sourceLine } from './source.ts';

function collect() {
  return {
    specs: cases.splice(0),
    hooks: {
      beforeAll: hooks.beforeAll.splice(0),
      afterAll: hooks.afterAll.splice(0),
      beforeEach: hooks.beforeEach.splice(0),
      afterEach: hooks.afterEach.splice(0),
    },
  };
}

async function findSpecs(folder: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
      files.push(...(await findSpecs(path)));
    if (entry.isFile() && /\.spec\.(ts|mjs)$/.test(entry.name)) files.push(path);
  }
  return files.sort();
}

let version = 0;
export async function discover(input: string, grep = '') {
  const root = resolve(input);
  const directory = (await stat(root)).isDirectory();
  const paths = directory ? await findSpecs(root) : [root];
  const suites = [];
  let id = 0;
  // Imports register tests and hooks. Keep each file's registrations separate.
  const revision = ++version;
  for (const path of paths) {
    const url = pathToFileURL(path).href + '?suite=' + revision;
    const source = (await readFile(path, 'utf8')).split(/\r?\n/);
    const file = directory ? relative(root, path).replaceAll('\\', '/') : basename(path);
    collect();
    try {
      await import(url);
    } catch (error) {
      collect();
      throw error;
    }
    const group = collect();
    const fileIndex: number = suites.length;
    const specs = group.specs
      .filter((s) => s.name.includes(grep))
      .map((s) => ({
        ...s,
        id: ++id,
        fileIndex,
        line: sourceLine(url, s.location),
      }));
    if (specs.length) suites.push({ file, fileIndex, source, url, specs, hooks: group.hooks });
  }
  if (!suites.length)
    throw Error('No matching tests. Check --grep and the import from this runner/index.ts');
  return suites;
}

export type Suites = Awaited<ReturnType<typeof discover>>;
