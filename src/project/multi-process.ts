import { existsSync, lstatSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { cached, temporaryLinks, unpack } from './managed-files.ts';
import { join } from 'node:path';

import { downloadAsset, sha256 } from './bridge-release.ts';
import { locate } from './locate.ts';
import type { Messages } from '../i18n/en.ts';

const plugin = {
  url: 'https://github.com/Patrix9999/MultiProcess/releases/download/1.1/MultiProcess.asi',
  size: 84992,
  digest: 'b2ee103beac1a068801744b2b8713ea38e4760eacbcd01818f0ce53d4baddce3',
};
const archive = {
  url: 'https://github.com/ThirteenAG/Ultimate-ASI-Loader/releases/download/v10.1.4/Ultimate-ASI-Loader-NoPDB.zip',
  size: 1156286,
  digest: '3b4b3a491ae0a55cb9c2a4ad0106dc4126368a7efb2e02d39d4f7119fd129a0a',
};
const loader = {
  size: 2938080,
  digest: '6598cf099c473621789a2553fe3dbcd892981755144ede5a1bbeb8678ac2e844',
};
const directory = 'GothicTest-MultiProcess';
// Union initializes before the ASI loader's default callback. Load the plugin
// early, outside Autorun. Leave the game's original Bink library in place.
const config = Buffer.from(
  [
    '[GlobalSets]',
    'LoadFromScriptsOnly=1',
    'LoadRecursively=0',
    'LoadExtraPlugins=' + directory + '\\MultiProcess.asi',
    'DontLoadFromDllMain=0',
    '',
  ].join('\r\n'),
);

/** Stage a verified loader only for the lifetime of this test process. */
export async function prepareMultiProcess(system: string, t: Messages) {
  const dll = locate(system, 'dinput.dll');
  const ini = locate(system, 'dinput.ini');
  const cache = locate(system, directory);
  const conflict = (path: string) => Error(t.multiConflict + ' ' + path);
  // An existing manual ASI installation owns its loader and settings.
  if (existsSync(locate(system, 'plugins', 'MultiProcess.asi'))) return;
  for (const path of [
    dll,
    ini,
    locate(system, 'Autorun', 'MultiProcess.dll'),
    locate(system, 'global.ini'),
  ])
    if (existsSync(path)) throw conflict(path);
  for (const name of ['scripts', 'plugins', 'update']) {
    const folder = locate(system, name);
    if (
      existsSync(folder) &&
      (await readdir(folder)).some((file) => /(?:\.asi|^global\.ini|^dinput\.ini)$/i.test(file))
    )
      throw conflict(folder);
  }
  await mkdir(cache, { recursive: true });
  if (!lstatSync(cache).isDirectory()) throw conflict(cache);
  const source = join(cache, 'loader.bin');
  const settings = join(cache, 'loader.ini');
  const labels = { ...t, bridgeNetwork: t.multiNetwork, bridgeInvalid: t.multiInvalid };
  await cached(
    join(cache, 'MultiProcess.asi'),
    plugin,
    () => downloadAsset(plugin, labels),
    t.multiInvalid,
  );
  await cached(
    source,
    loader,
    async () =>
      unpack(await downloadAsset(archive, labels), 'dinput8.dll', loader.size, t.multiInvalid),
    t.multiInvalid,
  );
  await cached(
    settings,
    { size: config.length, digest: sha256(config) },
    async () => config,
    t.multiInvalid,
  );
  return () =>
    temporaryLinks([
      [settings, ini],
      [source, dll],
    ]);
}
