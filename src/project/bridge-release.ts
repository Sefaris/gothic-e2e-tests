import { createHash } from 'node:crypto';
import type { Messages } from '../i18n/en.ts';

const repository = 'Sefaris/GothicTest';
const latest = `https://api.github.com/repos/${repository}/releases/latest`;
export const bridgeName = 'GothicTest.dll';
export const maxBridgeBytes = 32 * 1024 * 1024;

interface BridgeRelease {
  tag: string;
  url: string;
  size: number;
  digest: string;
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function request(url: string, t: Messages): Promise<Response> {
  const response = await fetch(url, {
    headers: {
      Accept: url === latest ? 'application/vnd.github+json' : 'application/octet-stream',
      'User-Agent': 'gothic-e2e-tests',
    },
    signal: AbortSignal.timeout(30000),
  }).catch((cause: unknown) => {
    throw Error(t.bridgeNetwork, { cause });
  });
  if (response.status === 404 && url === latest) throw Error(t.bridgeUnavailable);
  if (!response.ok) throw Error(`${t.bridgeNetwork} (HTTP ${response.status})`);
  return response;
}

/** Resolve one published DLL. Never follow an arbitrary asset URL supplied by the project. */
export async function latestBridge(t: Messages): Promise<BridgeRelease> {
  const response = await request(latest, t);
  const data: unknown = await response.json().catch(() => null);
  if (
    !record(data) ||
    data.draft !== false ||
    data.prerelease !== false ||
    typeof data.tag_name !== 'string' ||
    !/^[a-zA-Z0-9][\w.-]{0,99}$/.test(data.tag_name) ||
    !Array.isArray(data.assets)
  )
    throw Error(t.bridgeUnavailable);
  const tag = data.tag_name;
  const url = `https://github.com/${repository}/releases/download/${tag}/${bridgeName}`;
  const asset: unknown = data.assets.find(
    (item: unknown) => record(item) && item.name === bridgeName,
  );
  if (
    !record(asset) ||
    asset.browser_download_url !== url ||
    typeof asset.size !== 'number' ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 64 ||
    asset.size > maxBridgeBytes ||
    typeof asset.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)
  )
    throw Error(t.bridgeUnavailable);
  return { tag, url, size: asset.size, digest: asset.digest.slice(7).toLowerCase() };
}

// Inspect the PE32 headers without loading the downloaded library.
export function isX86Dll(bytes: Buffer) {
  if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) return false;
  const pe = bytes.readUInt32LE(0x3c);
  return (
    pe >= 64 &&
    pe + 26 <= bytes.length &&
    bytes.readUInt32LE(pe) === 0x4550 &&
    bytes.readUInt16LE(pe + 4) === 0x14c &&
    (bytes.readUInt16LE(pe + 22) & 0x2000) !== 0 &&
    bytes.readUInt16LE(pe + 24) === 0x10b
  );
}

/** Bound the transfer by the size of the selected asset and verify GitHub's SHA-256 digest. */
export async function downloadBridge(release: BridgeRelease, t: Messages): Promise<Buffer> {
  const bytes = await downloadAsset(release, t);
  if (!isX86Dll(bytes)) throw Error(t.bridgeInvalid);
  return bytes;
}

export async function downloadAsset(
  release: Pick<BridgeRelease, 'url' | 'size' | 'digest'>,
  t: Messages,
): Promise<Buffer> {
  const response = await request(release.url, t);
  const reader = response.body?.getReader();
  if (!reader) throw Error(t.bridgeInvalid);
  const bytes = Buffer.alloc(release.size);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read().catch((cause: unknown) => {
      throw Error(t.bridgeNetwork, { cause });
    });
    if (done) break;
    if (length + value.length > bytes.length) {
      await reader.cancel();
      throw Error(t.bridgeInvalid);
    }
    bytes.set(value, length);
    length += value.length;
  }
  if (length !== release.size || sha256(bytes) !== release.digest) throw Error(t.bridgeInvalid);
  return bytes;
}
