import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AltRenderer } from '../project/settings.ts';
import type { Messages } from '../i18n/en.ts';
import { downloadAsset, sha256 } from '../project/bridge-release.ts';
import { cached, temporaryLinks, unpack } from '../project/managed-files.ts';
import { locate } from '../project/locate.ts';
import { backupPath, hideFile, isGd3d11 } from './dx11.ts';

const archive = {
  url: 'https://github.com/SaiyansKing/Gothic-LegacyAltRenderer/releases/download/v1.5/LegacyAltRenderer.zip',
  size: 5855100,
  digest: 'a64c510128174b7d10b5c331c6d383658cb7e456a3f1f5dd274c3bdbe20f44d1',
};
const wrapper = {
  name: 'ddraw.dll',
  size: 110592,
  digest: '78cb987fa4b9b2d0f6d5290d46da4d810ad732ed1b6fb062bcebf64a982f1f32',
};
// Values used by LegacyAltRenderer 1.5 in legacyaltrenderer.ini.
export const backendIds: Record<AltRenderer, number> = {
  dx7: 7,
  dx9: 9,
  vulkan: 6,
  'vulkan-legacy': 5,
  opengl: 3,
};
function extraLibraries(backend: AltRenderer) {
  switch (backend) {
    case 'vulkan':
      return [
        {
          name: 'dxvk2.dll',
          size: 7856142,
          digest: '265888c31ca78dffa290c39cb7e50bfb02762590e41927906e46fb32f01497fa',
        },
      ];
    case 'vulkan-legacy':
      return [
        {
          name: 'dxvk.dll',
          size: 3305486,
          digest: 'b6cfa2cd62af73b80d461085d126004b0e22dd3944c9246c58e3a68e747b56b6',
        },
      ];
    case 'opengl':
      return [
        {
          name: 'd3d9onGL.dll',
          size: 377321,
          digest: '819e2726d92cb5b9e6f685ccd4e91759f27b29f30db6bb0dc250da44f30471ab',
        },
        {
          name: 'wined3d.dll',
          size: 3936482,
          digest: 'e4befc5ef35d4dd9bfd5fe0ba4761994281a8e8c225c6591c223cd41be725e98',
        },
      ];
    default:
      return [];
  }
}

// v1.5 writes both values on attach. Preserve other edits and the original
// encoding, even if the game rewrites unrelated lines during this session.
export function rememberBink(system: string) {
  const path = locate(system, 'SystemPack.ini');
  const original = existsSync(path) ? readFileSync(path, 'latin1') : '';
  const key = /^[ \t]*(FixBink(?:New)?)[ \t]*=.*$/i;
  const previous = new Map<string, string>();
  function visit(text: string, change: (line: string, name: string) => string) {
    let debug = false;
    return text
      .split(/(?<=\n)/)
      .map((line) => {
        if (/^\s*\[/.test(line)) debug = /^\s*\[debug\]/i.test(line);
        const name = debug && key.exec(line.trimEnd())?.[1];
        return name ? change(line, name.toLowerCase()) : line;
      })
      .join('');
  }
  visit(original, (line, name) => {
    previous.set(name, line);
    return line;
  });
  return () => {
    if (!existsSync(path)) return;
    const current = readFileSync(path, 'latin1');
    const restored = visit(current, (line, name) =>
      /=\s*false\s*$/i.test(line) ? (previous.get(name) ?? '') : line,
    );
    if (restored !== current) writeFileSync(path, restored, 'latin1');
  };
}

function installed({ path, size, digest }: { path: string; size: number; digest: string }) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() && info.size === size && sha256(readFileSync(path)) === digest;
}

// Load only the files needed by the selected backend. A cached archive also
// allows switching backends offline after the first download.
export async function prepareAltRenderer(
  system: string,
  t: Messages,
  backend: AltRenderer = 'dx9',
) {
  const dll = locate(system, 'ddraw.dll');
  const ini = locate(system, 'legacyaltrenderer.ini');
  const cache = locate(system, 'GothicTest-LegacyAltRenderer');
  const settings = join(cache, backend + '.ini');
  const config = Buffer.from('Renderer = ' + backendIds[backend] + '\r\nSkipLauncher = True\r\n');
  const libraries = [wrapper, ...extraLibraries(backend)].map((file) => ({
    ...file,
    path: locate(system, file.name),
    source: join(cache, file.name + '.bin'),
  }));
  function check() {
    for (const path of [dll, ini]) {
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (existsSync(backupPath(path)) || (file && !file.isFile()))
        throw Error(t.altConflict + ' ' + path);
    }
    for (const file of libraries) {
      if (
        lstatSync(file.path, { throwIfNoEntry: false }) &&
        !installed(file) &&
        !(file.path === dll && isGd3d11(file.path))
      )
        throw Error(t.altConflict + ' ' + file.path);
    }
  }
  check();
  await mkdir(cache, { recursive: true });
  if (!lstatSync(cache).isDirectory()) throw Error(t.altConflict + ' ' + cache);
  let zip: Buffer | undefined;
  for (const file of libraries) {
    if (installed(file)) continue;
    await cached(
      file.source,
      file,
      async () => {
        if (!zip) {
          const path = join(cache, 'LegacyAltRenderer-1.5.zip');
          const labels = { ...t, bridgeNetwork: t.altNetwork, bridgeInvalid: t.altInvalid };
          await cached(path, archive, () => downloadAsset(archive, labels), t.altInvalid);
          zip = readFileSync(path);
        }
        return unpack(zip, 'System/' + file.name, file.size, t.altInvalid);
      },
      t.altInvalid,
    );
  }
  await cached(
    settings,
    { size: config.length, digest: sha256(config) },
    async () => config,
    t.altInvalid,
  );
  return () => {
    check();
    const restoreBink = rememberBink(system);
    const actions: (() => void)[] = [];
    function restore() {
      while (actions.length) {
        actions.at(-1)!();
        actions.pop();
      }
    }
    try {
      const entries: [string, string][] = [[settings, ini]];
      if (existsSync(ini)) actions.push(hideFile(ini));
      for (const file of libraries) {
        if (installed(file)) continue;
        if (file.path === dll && existsSync(dll)) actions.push(hideFile(dll));
        entries.push([file.source, file.path]);
      }
      actions.push(temporaryLinks(entries));
      actions.unshift(restoreBink);
    } catch (error) {
      restore();
      throw error;
    }
    return restore;
  };
}
