export function sourceLine(url: string, stack = new Error().stack ?? ''): number | null {
  const match = stack.split('\n').find((row) => row.includes(url + ':'));
  if (!match) return null;
  const line = Number(match.slice(match.indexOf(url + ':') + url.length + 1).split(':')[0]);
  return Number.isInteger(line) && line > 0 ? line : null;
}
