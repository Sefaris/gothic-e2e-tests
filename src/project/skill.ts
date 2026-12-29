import { cp, mkdir, readFile, lstat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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

const begin = '<!-- gothic-e2e:begin -->';
const end = '<!-- gothic-e2e:end -->';
const liveGuidance = `- To control a running test copy, use \`npx gothic-test sessions\` and \`npx gothic-test send NAME get_state\`. Start an opt-in session with \`npx gothic-test live NAME --headless --multiprocess --slot 1\` or Studio Live. Verify the name and PID before sending input. Use \`stop\` to release inputs, \`quit\` only for your own session.
- For Live sessions with \`gameActions\`, use \`draw\`, wait for the weapon animation, then send \`attack\`, \`attack left\`, \`block 500\` or \`sheath\`. The client also accepts \`turn right 250\`, \`jump\`, \`sneak\` and \`inventory\`. Check the resulting state.
- With \`perception\`, keep \`npx gothic-test attach NAME\` open. Read \`observe subscribe rate=5\` and \`actions\`. Use \`waypoints find TEXT\`, \`route to NAME\`, \`navigate waypoint NAME\`, \`interact ID\` or \`item pick ID\`, then check \`action status ID\`. Detaching cancels your ongoing action. Use \`dialog state\`, \`skip\`, \`skip all\` and \`dialog choose ID\` for conversations. Skipping stops before a choice. Request screenshots only as needed.
- Default Live is fair. Verify \`policy\` and PID. Use \`waypoints list local\`, \`waypoints list discovered\` and \`npc find TEXT\` for witnessed places and sightings. Copy returned \`WP_\` names into fair routes. Only reuse your own \`waypoints export\` with \`--learned-map FILE\` on a matching profile and world. Check \`dialog history after=N\` and \`combat state after=N\` for gaps, especially after skipping. Use \`journal open\`, \`journal state\`, \`journal close\`. Wait for \`draw melee\`, \`draw ranged\`, \`spell select INSTANCE\` or \`spell cycle\` with \`action status ID\`. Verify casts and loot transfers by their confirmed result.
- In compatible Live sessions, \`--fair-motor\` opts into local geometry and measured turns on the discovered graph. Inspect \`geometry 150\`, verify adjacent points, and check \`action status ID\` before retrying. For pre-contact interruption enable \`combat watch radius=1200 interrupt=on\` when \`combatPreContact\` is true. Keep one controller. Verify \`hero.weaponState\`, actual pickup availability and inventory delta. Shared NPC names are hints only. Prefer new dialogue and open journal tasks. \`--trace\` logs bounded local diagnostics.
- With \`combatWatch\` in Live info, poll \`combat watch\` while planning and moving. Recheck tick, risk, lastDamage and lost before acting. Stop or cancel the current action through the same controller. With \`liveInventoryCursor\`, read \`inventory state\` before each guarded arrow or explicit item pulse. Check pane, tick, selection, requirements and actual effects. Never retry an unconfirmed pulse.
- Use explicit \`--assisted\` for full WayNet, globals, sync and script diagnostics. For read-only story checks use \`quest_state\`, \`flags get Kapitel RavenAway CHOOSE_WAY\`, \`dialog inspect NPC_ID\`, \`journal inspect QUEST_ID\` or \`snapshot fields=hero,nearby,dialog,quests,flags\`. Treat null as unknown. Use the local compendium for conditions. Never change story flags or invoke script functions to test availability in Live.
- After upgrading the runner, check the bundled instructions with \`npx gothic-test update-agent --check\` and refresh them with \`npx gothic-test update-agent\`.`;

function agentText(previous: string) {
  const newline = previous.includes('\r\n') ? '\r\n' : '\n';
  const legacy = instructions.replaceAll('\n', newline);
  const managed = [begin, instructions.trimEnd(), liveGuidance, end]
    .join('\n')
    .replaceAll('\n', newline);
  const start = previous.indexOf(begin),
    finish = previous.indexOf(end);
  if (start >= 0 || finish >= 0) {
    if (
      start < 0 ||
      finish < start ||
      start !== previous.lastIndexOf(begin) ||
      finish !== previous.lastIndexOf(end)
    )
      throw Error('Invalid gothic-e2e markers in AGENTS.md');
    return previous.slice(0, start) + managed + previous.slice(finish + end.length);
  }
  if (previous.includes(legacy)) return previous.replace(legacy, managed + newline);
  // A project may already have hand-written guidance pointing to this skill.
  // Do not duplicate it or claim ownership of custom instructions.
  if (previous.includes('.agents/skills/gothic-e2e/SKILL.md')) return previous;
  return previous + (previous ? newline + newline : '') + managed + newline;
}

export async function setupAgent(root: string) {
  const file = join(root, 'AGENTS.md');
  const previous = existsSync(file) ? await readFile(file, 'utf8') : '';
  if (previous.includes('.agents/skills/gothic-e2e/SKILL.md')) return;
  await writeFile(file, agentText(previous));
}

/** Update only the distributed skill files and the marked guidance in AGENTS.md. */
export async function updateAgent(root: string, check = false) {
  const relative = join('.agents', 'skills', name);
  const targets = [
    'AGENTS.md',
    join(relative, 'SKILL.md'),
    join(relative, 'agents', 'openai.yaml'),
  ];
  const changes = [];
  for (const path of targets) {
    const file = join(root, path);
    for (let p = file; p !== root; p = dirname(p)) {
      const stat = await lstat(p).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (stat?.isSymbolicLink()) throw Error('Cannot update a linked path: ' + p);
      if (dirname(p) === p) break;
    }
    const previous = existsSync(file) ? await readFile(file, 'utf8') : undefined;
    const next =
      path === 'AGENTS.md'
        ? agentText(previous ?? '')
        : await readFile(
            join(packageRoot, 'skills', name, path.slice(relative.length + 1)),
            'utf8',
          );
    if (previous?.replaceAll('\r\n', '\n') !== next.replaceAll('\r\n', '\n'))
      changes.push({ file, path, previous, next });
  }
  let backup: string | undefined;
  if (!check && changes.length) {
    for (const { path, previous } of changes) {
      if (previous === undefined) continue;
      if (!backup) {
        backup = join(root, '.agents', 'gothic-e2e-backup-' + randomUUID());
        await mkdir(backup, { recursive: true, mode: 0o700 });
        await writeFile(join(backup, '.gitignore'), '*\n', { flag: 'wx' });
      }
      const copy = join(backup, path);
      await mkdir(dirname(copy), { recursive: true });
      await writeFile(copy, previous, { flag: 'wx' });
    }
    for (const { file, next } of changes) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, next);
    }
  }
  return { current: !check || changes.length === 0, files: changes.map((c) => c.path), backup };
}
