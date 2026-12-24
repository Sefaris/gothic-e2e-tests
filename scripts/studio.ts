import { spawn } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const project = resolve(import.meta.dirname, '../studio');
const target = resolve(process.argv[2] ?? join(project, 'target'));
const output = resolve(process.argv[3] ?? join(project, '../native'));
// On Linux, MinGW builds the Windows programs and Wine runs their tests.
const triple = process.platform === 'win32' ? '' : 'x86_64-pc-windows-gnu';
for (const command of ['test', 'build']) {
  const args = [command, '--locked', '--release', '--target-dir', target];
  await new Promise<void>((ok, fail) => {
    const cargo = spawn('cargo', triple ? [...args, '--target', triple] : args, {
      cwd: project,
      stdio: 'inherit',
      env: { CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUNNER: 'wine', ...process.env },
    });
    cargo.once('error', fail);
    cargo.once('exit', (code) => (code === 0 ? ok() : fail(Error('cargo ' + command + ' failed'))));
  });
}
await mkdir(output, { recursive: true });
await Promise.all(
  ['GothicTestStudio.exe', 'GothicDesktop.exe'].map((name) =>
    copyFile(join(target, triple, 'release', name), join(output, name)),
  ),
);
