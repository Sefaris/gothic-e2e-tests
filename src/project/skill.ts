import { cp, mkdir, readFile, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const packageRoot = resolve(
  import.meta.dirname,
  import.meta.url.endsWith('.ts') ? '../..' : '..',
);
const name = 'gothic-e2e';

/** Copy the bundled skill to the current repository. Preserve an existing local version. */
export async function installSkill(root: string) {
  const parent = join(root, '.agents', 'skills');
  const target = join(parent, name);
  await mkdir(parent, { recursive: true });
  if (existsSync(target)) return { target, created: false };
  await cp(join(packageRoot, 'skills', name), target, {
    recursive: true,
    force: false,
    errorOnExist: true,
  });
  return { target, created: true };
}

const instructions = `## Gothic E2E tests

- Read [.agents/skills/gothic-e2e/SKILL.md](.agents/skills/gothic-e2e/SKILL.md) before writing or reviewing gameplay tests.
- Use named imports from \`@sefaris/gothic-e2e-tests\` in TypeScript. Group cases with \`describe\`, register them with \`test\` or \`it\`, and await game commands in order.
- Run \`npm run tests:list\` to check discovery. Use \`npm run tests:studio\` for debugging or \`npm run tests:run -- --headless\` on a dedicated test installation.
- To run games concurrently, use \`--multiprocess\` on separate, fully initialized game copies. The first enabled run downloads [MultiProcess](https://github.com/Patrix9999/MultiProcess) and its ASI loader. Keep them out of Union Autorun. Add \`--no-dx11\` to skip GD3D11. If headless screenshots are blank, use \`--alt-renderer\` for LegacyAltRenderer DX9 (downloaded on first use). Select the backend with \`--renderer dx9\` or \`"renderer": "dx9"\` in the local config. DX11 uses installed GD3D11. Both renderer selection and MultiProcess are in Studio Settings.
- Keep \`gothic-test.config.json\`, local game data, saves and reports out of Git. Share the example configuration.
`;

export async function setupAgent(root: string) {
  const file = join(root, 'AGENTS.md');
  const previous = existsSync(file) ? await readFile(file, 'utf8') : '';
  if (previous.includes('.agents/skills/gothic-e2e/SKILL.md')) return;
  await appendFile(file, (previous ? '\n\n' : '') + instructions);
}
