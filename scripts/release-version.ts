import { readFile } from 'node:fs/promises';

interface PublishedVersion {
  releaseCommit?: string;
  gitHead?: string;
}

type Versions = Record<string, PublishedVersion>;

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Treat the tracked version as a floor. Retries reuse the version for this exact commit. */
export function planRelease(minimum: string, commit: string, versions: Versions) {
  if (!stable.test(minimum)) throw Error('Expected a stable version in package.json');
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error('Expected a full Git commit SHA');

  // Numeric sorting is sufficient here because the filter excludes prereleases and build metadata.
  const order = new Intl.Collator('en', { numeric: true });
  let latest: string | undefined;
  for (const [published, metadata] of Object.entries(versions)) {
    if (!stable.test(published)) continue;
    if ((metadata.releaseCommit ?? metadata.gitHead) === commit) {
      return { version: published, published: true };
    }
    if (!latest || order.compare(published, latest) > 0) latest = published;
  }
  if (!latest || order.compare(minimum, latest) > 0) {
    return { version: minimum, published: false };
  }
  const version = latest.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  return { version, published: false };
}

/** Only an absent package counts as a first publication. Fail closed on registry errors. */
export async function publishedVersions(name: string, request = fetch): Promise<Versions> {
  const response = await request('https://registry.npmjs.org/' + name.replace('/', '%2f'), {
    signal: AbortSignal.timeout(20000),
    cache: 'no-store',
  });
  if (response.status === 404) return {};
  if (!response.ok) throw Error(`npm registry returned HTTP ${response.status}`);
  const data = await response.json();
  if (
    data.name !== name ||
    !data.versions ||
    typeof data.versions !== 'object' ||
    Array.isArray(data.versions)
  ) {
    throw Error('Unexpected npm package metadata');
  }
  return data.versions;
}

if (import.meta.main) {
  const { name, version } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  );
  const plan = planRelease(version, process.env.GITHUB_SHA ?? '', await publishedVersions(name));
  console.log(`version=${plan.version}\npublished=${plan.published}`);
}
