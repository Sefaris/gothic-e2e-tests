import { spawn } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const project = resolve(import.meta.dirname, '../studio');
const target = resolve(process.argv[2] ?? join(project, 'target'));
const output = resolve(process.argv[3] ?? join(project, '../native'));
for (const command of ['test', 'build']) {
  await new Promise<void>((ok, fail) => {
    const cargo = spawn('cargo', [command, '--locked', '--release', '--target-dir', target], {
      cwd: project,
      stdio: 'inherit',
    });
    cargo.once('error', fail);
    cargo.once('exit', (code) => (code === 0 ? ok() : fail(Error('cargo ' + command + ' failed'))));
  });
}
await mkdir(output, { recursive: true });
await Promise.all(
  ['GothicTestStudio.exe', 'GothicDesktop.exe'].map((name) =>
    copyFile(join(target, 'release', name), join(output, name)),
  ),
);
