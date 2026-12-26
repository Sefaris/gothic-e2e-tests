import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { messages } from '../i18n/index.ts';
import {
  bridgeName,
  downloadBridge,
  latestBridge,
  maxBridgeBytes,
  sha256,
} from './bridge-release.ts';
import { inspectInstallation, installedBridgeName } from './installation.ts';
import { locate } from './locate.ts';
import type { ProjectSettings } from './settings.ts';

type Destination = Pick<ProjectSettings, 'game' | 'engine' | 'profile' | 'language'>;

async function info(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function checkFolder(path: string, invalid: string) {
  const dir = await info(path);
  if (dir && !dir.isDirectory()) throw Error(invalid + ' ' + path);
}

async function readInstalled(path: string, invalid: string) {
  const entry = await info(path);
  if (!entry) return null;
  if (!entry.isFile() || entry.size > maxBridgeBytes) throw Error(invalid + ' ' + path);
  return readFile(path);
}

/** Install or refresh the separately published bridge. A check never writes files or downloads a DLL. */
export async function installBridge(options: Destination, checkOnly = false) {
  const { game, engine, profile, language } = options;
  const t = messages(language);
  const system = locate(game, 'System');
  const autorun = locate(system, 'Autorun');
  const backups = join(system, 'GothicTest-backups');
  await Promise.all([checkFolder(system, t.badPath), checkFolder(autorun, t.badPath)]);
  const target = locate(autorun, await installedBridgeName(autorun));
  const { checks, missing } = await inspectInstallation(game, engine, profile);
  const required = checks
    .filter((c) => c.key === 'game' || c.key === 'union')
    .flatMap((c) => c.files);
  const absent = missing.filter((file) => required.includes(file));
  if (absent.length) throw Error(`${t.missing} ${absent.join(', ')} — ${game}`);

  const existing = await readInstalled(target, t.badPath);
  const release = await latestBridge(t);
  const result = (label: string, current: boolean, backup?: string) => ({
    message: `${label} · ${release.tag}`,
    current,
    target,
    backup,
  });
  const digest = existing && sha256(existing);
  if (digest === release.digest) return result(t.bridgeCurrent, true);
  if (checkOnly) return result(existing ? t.bridgeDifferent : t.bridgeMissing, false);

  const bytes = await downloadBridge(release, t);
  const id = randomUUID();
  const temp = join(autorun, `.${bridgeName}.${id}.tmp`);
  let backup: string | undefined;
  try {
    await checkFolder(system, t.badPath);
    await mkdir(autorun, { recursive: true });
    await checkFolder(autorun, t.badPath);
    await writeFile(temp, bytes, { flag: 'wx' });
    // Never overwrite a local build that changed during the network request.
    const current = await readInstalled(target, t.badPath);
    if ((current && sha256(current)) !== digest) throw Error(t.bridgeChanged);
    if (existing) {
      await checkFolder(backups, t.badPath);
      await mkdir(backups, { recursive: true });
      backup = join(backups, `GothicTest-${Date.now()}-${id}.bak`);
      await writeFile(backup, existing, { flag: 'wx' });
    }
    // Same-directory rename keeps the old DLL in place if Windows refuses replacement.
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    if (
      error instanceof Error &&
      'code' in error &&
      ['EPERM', 'EACCES', 'EBUSY'].includes(String(error.code))
    )
      throw Error(t.bridgeLocked + ' ' + target, { cause: error });
    throw error;
  }
  return result(existing ? t.bridgeUpdated : t.bridgeInstalled, true, backup);
}
