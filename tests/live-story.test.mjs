import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';

async function fixture() {
  const commands = [];
  const dialog = {
    npc: 'npc:9',
    info: 'DIA_CURRENT',
    information: 'DIA_CURRENT_INFO',
    phase: 'choice',
    options: [{ id: 'choice:2:1', label: 'Yes', script: 'DIA_YES' }],
  };
  const story = {
    tick: 78,
    guild: 2,
    dialog,
    lastChoice: { npc: 'npc:9', id: 'choice:1:3', label: 'Ask' },
  };
  const globals = {
    KAPITEL: 2,
    RAVENAWAY: 0,
    PLAYER_ISAPPRENTICE: 1,
    RX_ISSCOUTWAY: 0,
    'REALMODE[2]': 1,
    TOPIC_TEST: 'Zażółć',
  };
  const topic = { id: 'quest:1', title: globals.TOPIC_TEST, status: 'running', latest: 'Entry' };
  const owner = new LiveControl(
    { perception: true },
    async (command) => {
      commands.push(command);
      if (command === 'state')
        return { frame: 78, world: 'WORLD', hero: { hp: 30, guild: 5, x: 1, y: 2, z: 3 } };
      if (command.startsWith('sense flags '))
        return command
          .slice('sense flags '.length)
          .split(',')
          .map((s) => globals[s] ?? null);
      if (command === 'sense story') return story;
      if (command === 'sense journal all' || command === 'sense journal') return [topic];
      if (command === 'sense journal quest:1' || command === 'sense journal TOPIC_TEST')
        return { ...topic, entries: [topic.latest] };
      if (command === 'sense infos npc:9')
        return {
          npc: 'npc:9',
          dialog,
          records: { infos: [{ id: 'DIA_CURRENT', known: false }] },
          lastChoice: story.lastChoice,
        };
      if (command === 'sense scan all 1500 120 20 0')
        return { tick: 78, world: 'WORLD', nearby: [{ id: 'npc:9' }], hero: {} };
      throw Error('Unexpected request: ' + command);
    },
    '.',
    [],
  );
  await owner.frame('state');
  commands.length = 0;
  return { commands, story, send: (command) => owner.execute(command) };
}

test('flags retain caller spelling, zero, strings and null, and batch within protocol 1', async () => {
  const { commands, send } = await fixture();
  assert.deepEqual(await send('flags get Kapitel RavenAway CHOOSE_WAY'), {
    Kapitel: 2,
    RavenAway: 0,
    CHOOSE_WAY: null,
  });
  assert.deepEqual(commands, ['sense flags KAPITEL,RAVENAWAY,CHOOSE_WAY']);
  assert.equal(await send('flag get unknown'), null);
  assert.equal(await send('flag get realmode[2]'), 1);
  assert.equal(await send('flag get Topic_test'), 'Zażółć');
  const many = Array.from({ length: 24 }, (_, i) => 'FLAG_NEAR_LIMIT_' + i);
  const batch = await send('flags get ' + many.join(' '));
  assert.deepEqual(Object.keys(batch), many);
  assert.ok(commands.every((c) => c.startsWith('sense flags ') && c.length <= 128));
});

test('story and journal read current records without checking script conditions', async () => {
  const { commands, story, send } = await fixture();
  const result = await send('quest_state');
  assert.equal(result.chapter, 2);
  assert.equal(result.master, 1);
  assert.equal(result.guild, 2);
  assert.equal(result.displayGuild, 5);
  assert.equal(result.mode, null);
  assert.equal(result.specialization.RX_IsScoutWay, 0);
  assert.equal(result.difficulty['RealMode[2]'], 1);
  assert.deepEqual(result.activeScripts.choices, ['DIA_YES']);
  assert.deepEqual(result.lastChoice, story.lastChoice);
  const quest = result.quests[0];
  assert.deepEqual(await send('journal list'), [quest]);
  assert.deepEqual((await send('journal inspect ' + quest.id)).entries, ['Entry']);
  assert.equal((await send('journal inspect TOPIC_TEST')).id, quest.id);
  const info = await send('dialog inspect npc:9');
  assert.equal(info.status, 'choice');
  assert.equal(info.records.infos[0].known, false);
  assert.equal(info.dialog.options[0].id, 'choice:2:1');
  assert.ok(commands.every((c) => /^sense (flags |infos |journal|story)/.test(c)));
});

test('snapshot selects fields without advancing and rejects mixed ticks', async () => {
  const { commands, story, send } = await fixture();
  const compact = await send('snapshot fields=hero');
  assert.deepEqual(compact.hero.pos, [1, 2, 3]);
  assert.equal(compact.flags, undefined);
  assert.deepEqual(commands, []);
  const result = await send(
    'snapshot fields=hero,nearby,dialog,quests,flags flags=Kapitel,RavenAway',
  );
  assert.equal(result.tick, 78);
  assert.deepEqual(result.flags, { Kapitel: 2, RavenAway: 0 });
  assert.deepEqual(result.dialog, story.dialog);
  assert.equal(result.nearby[0].id, 'npc:9');
  assert.equal(result.quests[0].id, 'quest:1');
  assert.deepEqual(commands, [
    'sense scan all 1500 120 20 0',
    'sense story',
    'sense journal',
    'sense flags KAPITEL,RAVENAWAY',
  ]);
  story.tick++;
  await assert.rejects(send('snapshot fields=dialog'), /frame changed/);
});

test('player commands never forward assignments, arbitrary scripts or invalid queries', async () => {
  const { commands, send } = await fixture();
  for (const bad of [
    'flag set Kapitel 4',
    'flags set TEST 1',
    'giveItem ITMI_GOLD',
    'setGlobal KAPITEL 3',
    'give ITMI_GOLD 2',
    'teleport 0 0 0',
    'goto HOME',
    'call DIA_X_CONDITION',
    'flag get A()',
    'flag get A.B',
    'flag get A[4095]',
    'flag get A B',
    'flags get',
    'flags get A a',
    'flag get HERO;',
    'quest_state set',
    'dialog inspect item:1',
    'dialog inspect npc:1 DIA_FOO',
    'journal inspect quest:0',
    'journal inspect QUEST()',
    'snapshot fields=hero,flags flags=BAD()',
    'snapshot fields=hero flags=A',
    'snapshot fields=quests,write',
    'snapshot fields=flags,flags',
    'snapshot fields=flags flags=A flags=B',
    'flags get ' + Array.from({ length: 25 }, (_, i) => 'FLAG' + i).join(' '),
  ])
    await assert.rejects(send(bad), undefined, bad);
  assert.deepEqual(commands, []);
});
