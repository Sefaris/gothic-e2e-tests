import test from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { locate } from '../src/project/locate.ts';
import { inspectInstallation } from '../src/project/installation.ts';
import { windowsPath, windowsProgram } from '../src/project/wine.ts';
import { launch } from '../src/transport/launcher.ts';

// The names come from a real mod installer. The file contents are fixtures.
async function installation(t) {
  const root = await mkdtemp(join(tmpdir(), 'gothic wine '));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all([
    mkdir(join(root, 'system', 'AUTORUN'), { recursive: true }),
    mkdir(join(root, 'DATA')),
  ]);
  const files = [
    'system/GOTHIC2.EXE',
    'system/UNION.PATCH',
    'system/AUTORUN/gothictest.dll',
    'system/VDFS32G.DLL',
    'system/mss32.dll',
    'system/binkw32.dll',
    'DATA/union.VDF',
    'vdfs.cfg',
  ];
  await Promise.all([
    ...files.map((file) => writeFile(join(root, file), 'test')),
    writeFile(join(root, 'system/SHW32.DLL'), 'Union\0', 'utf16le'),
    writeFile(join(root, 'system/GOTHIC.INI'), '[VIDEO]\r\nzVidResFullscreenX=1920\r\n'),
    writeFile(join(root, 'system/MOD.INI'), '[FILES]\r\n[SETTINGS]\r\n'),
    // A test copy may link its large archives to another installation.
    process.platform === 'win32'
      ? writeFile(join(root, 'DATA/WORLDS.VDF'), 'test')
      : symlink(join(root, 'DATA/union.VDF'), join(root, 'DATA/WORLDS.VDF')),
  ]);
  return root;
}

test('game files are found regardless of the case in their names', async (t) => {
  const root = await installation(t);
  const { binary, missing } = await inspectInstallation(root, 'auto', 'Mod.ini');
  assert.equal(binary, 'Gothic2.exe');
  assert.deepEqual(missing, []);
  // New files and folders keep the requested name.
  const saves = locate(root, 'saves_mod', 'savegame1');
  assert.equal(saves, join(root, 'saves_mod', 'savegame1'));
});

test(
  'a broken archive link does not count as game data',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await installation(t);
    const data = join(root, 'DATA');
    await rm(join(data, 'WORLDS.VDF'));
    await symlink(join(root, 'missing.vdf'), join(data, 'WORLDS.VDF'));
    const { missing } = await inspectInstallation(root, 'auto', 'Mod.ini');
    assert.deepEqual(missing, ['Data/*.vdf']);
  },
);

test('Windows programs run directly on Windows and through Wine elsewhere', (t) => {
  const previous = process.env.GOTHIC_TEST_WINE;
  t.after(() => {
    if (previous === undefined) delete process.env.GOTHIC_TEST_WINE;
    else process.env.GOTHIC_TEST_WINE = previous;
  });
  delete process.env.GOTHIC_TEST_WINE;
  assert.deepEqual(windowsProgram('a.exe', ['b'], 'win32'), ['a.exe', ['b']]);
  assert.deepEqual(windowsProgram('a.exe', ['b'], 'linux'), ['wine', ['a.exe', 'b']]);
  process.env.GOTHIC_TEST_WINE = '/opt/my wine/run';
  assert.deepEqual(windowsProgram('a.exe', [], 'linux'), ['/opt/my wine/run', ['a.exe']]);
  assert.equal(windowsPath('C:\\Games', 'win32'), 'C:\\Games');
  assert.equal(windowsPath('/home/me/my tests', 'linux'), 'Z:\\home\\me\\my tests');
});

// Stands in for Wine, the desktop helper and the game, and speaks the bridge protocol over stdio.
const wine = `#!${process.execPath}
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
function reply(value) {
  const json = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(8);
  head.writeUInt32LE(json.length);
  process.stdout.write(Buffer.concat([head, json]));
}
if (args[0] === 'tasklist.exe') process.exit();
const {
  DISPLAY: display,
  GOTHIC_TEST_ENGINE: engine,
  GOTHIC_TEST_VIDEO_DIR: video,
  GOTHIC_TEST_EARLY: early,
} = process.env;
if (early) process.exit(1);
reply({ protocol: 1 });
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'crash') process.exit(255);
  reply(line === 'quit' ? true : { args: args.slice(1), cwd: process.cwd(), display, engine, video });
  if (line === 'quit') process.exit();
}
`;

test(
  'on Linux the helper relays the game over stdio',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = await installation(t);
    const program = join(root, 'wine.mjs');
    await writeFile(program, wine, { mode: 0o755 });
    const names = [
      'DISPLAY',
      'GOTHIC_TEST_WINE',
      'GOTHIC_TEST_DESKTOP',
      'GOTHIC_TEST_DISPLAY',
      'GOTHIC_TEST_EARLY',
    ];
    const previous = names.map((name) => process.env[name]);
    t.after(() =>
      names.forEach((name, i) => {
        if (previous[i] === undefined) delete process.env[name];
        else process.env[name] = previous[i];
      }),
    );
    process.env.GOTHIC_TEST_WINE = process.env.GOTHIC_TEST_DESKTOP = program;
    process.env.DISPLAY = ':0';
    process.env.GOTHIC_TEST_DISPLAY = ':7';
    const options = {
      game: root,
      folder: join(root, 'results'),
      profile: 'Mod.ini',
      headed: false,
      timeout: 10000,
      screenshots: 'off',
      timeMultiplier: 1,
      logger: { log() {}, warn() {}, error() {} },
    };

    const session = await launch(options);
    const state = await session.request('state');
    assert.deepEqual(state.args, ['--wine', '-game:Mod.ini', '-zRes:640,480,32']);
    assert.equal(basename(state.cwd), 'system');
    assert.equal(state.engine, 'g2');
    assert.equal(state.display, ':7');
    assert.equal(state.video, windowsPath(options.folder));
    await session.close();

    const crashing = await launch({ ...options, headed: true });
    const { args, display } = await crashing.request('state');
    assert.equal(args.at(-1), '-zwindow');
    assert.equal(display, ':0');
    await assert.rejects(crashing.request('crash'), /disconnected|exited with code 255/);
    await assert.rejects(crashing.close(), /Abnormal game exit: 255/);

    process.env.GOTHIC_TEST_EARLY = '1';
    const waits = [];
    await assert.rejects(
      launch(options, undefined, async (ms) => waits.push(ms)),
      /Game exited with code 1/,
    );
    assert.equal(waits.length, 4);
  },
);
