/**
 * Command and arguments that start a Windows program. Linux runs it through Wine.
 * GOTHIC_TEST_WINE replaces the default command with another build or a wrapper script.
 */
export function windowsProgram(
  file: string,
  args: string[],
  platform = process.platform,
): [string, string[]] {
  if (platform === 'win32') return [file, args];
  return [process.env.GOTHIC_TEST_WINE || 'wine', [file, ...args]];
}

/** Wine maps drive Z to the root of the Linux file system. */
export function windowsPath(path: string, platform = process.platform): string {
  return platform === 'win32' ? path : 'Z:' + path.replaceAll('/', '\\');
}
