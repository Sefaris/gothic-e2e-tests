import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { link, unlink, writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { sha256 } from './bridge-release.ts';

interface VerifiedFile {
  size: number;
  digest: string;
}

// These pinned ZIPs have local headers with sizes, no data descriptors.
// Read only the requested member into memory, never extract arbitrary paths.
export function unpack(zip: Buffer, name: string, size: number, invalid: string) {
  for (let offset = 0; offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50;) {
    const endName = offset + 30 + zip.readUInt16LE(offset + 26);
    const start = endName + zip.readUInt16LE(offset + 28);
    const end = start + zip.readUInt32LE(offset + 18);
    if (end > zip.length || zip.readUInt16LE(offset + 6) & 8) break;
    if (zip.toString('ascii', offset + 30, endName) === name) {
      if (zip.readUInt16LE(offset + 8) !== 8 || zip.readUInt32LE(offset + 22) !== size) break;
      return inflateRawSync(zip.subarray(start, end), { maxOutputLength: size });
    }
    offset = end;
  }
  throw Error(invalid);
}

export async function cached(
  path: string,
  expected: VerifiedFile,
  fetchBytes: () => Promise<Buffer>,
  invalid: string,
) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info) {
    if (
      !info.isFile() ||
      info.size !== expected.size ||
      sha256(readFileSync(path)) !== expected.digest
    )
      throw Error(invalid + ' ' + path);
    return;
  }
  const bytes = await fetchBytes();
  if (bytes.length !== expected.size || sha256(bytes) !== expected.digest) throw Error(invalid);
  const temp = path + '.' + randomUUID() + '.tmp';
  await writeFile(temp, bytes, { flag: 'wx' });
  try {
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
}

// Hard links are exclusive. Only remove the exact entries this launch made.
export function temporaryLinks(entries: [string, string][]) {
  const active = new Map<string, bigint>();
  const restore = () => {
    for (const [path, id] of [...active].reverse()) {
      if (lstatSync(path, { bigint: true, throwIfNoEntry: false })?.ino === id) unlinkSync(path);
      active.delete(path);
    }
  };
  try {
    for (const [from, to] of entries) {
      const id = lstatSync(from, { bigint: true }).ino;
      linkSync(from, to);
      active.set(to, id);
    }
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}
