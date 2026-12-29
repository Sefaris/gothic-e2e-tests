import { randomUUID } from 'node:crypto';
import type { GameState, Request } from '../api/types.ts';
import type { LiveInfo } from './ipc.ts';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid dialogue context');
  return value as Record<string, unknown>;
}
function text(value: unknown) {
  if (typeof value !== 'string') throw Error('Invalid dialogue text');
  return value;
}
function count(value: unknown, min = 0) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > 2147483647
  )
    throw Error('Invalid dialogue counter');
  return value;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw Error('Incomplete dialogue context');
  return value;
}

function menu(value: unknown) {
  if (value === null) return null;
  const d = object(value);
  const phase = text(d.phase);
  const snapshot = d.snapshot === null ? null : count(d.snapshot, 1);
  if (
    !['choice', 'speech', 'ending', 'trade'].includes(phase) ||
    (phase === 'choice') !== (snapshot !== null)
  )
    throw Error('Invalid menu phase');
  const npc = text(d.npc);
  if (!/^npc:[1-9]\d*$/.test(npc)) throw Error('Missing dialogue partner');
  const options = list(d.options).map((item, index) => {
    const o = object(item);
    if (!snapshot || o.id !== 'choice:' + snapshot + ':' + (index + 1))
      throw Error('Invalid dialogue option');
    return { id: text(o.id), label: text(o.label) };
  });
  return { npc, name: d.name === null ? null : text(d.name), phase, snapshot, options };
}

function currency(value: unknown) {
  if (value === null) return null;
  const balance = object(value);
  if (balance.kind !== 'trade' || balance.source !== 'inventory' || !text(balance.unit).trim())
    throw Error('Invalid trading balance');
  return {
    kind: 'trade' as const,
    source: 'inventory' as const,
    unit: text(balance.unit),
    amount: count(balance.amount),
  };
}

function journal(value: unknown) {
  const ids = new Set<string>();
  return list(value).map((item) => {
    const t = object(item);
    const id = text(t.id);
    const section = text(t.section);
    const status = text(t.status);
    const entries = list(t.entries).map(text);
    if (
      !/^quest:[1-9]\d*$/.test(id) ||
      ids.has(id) ||
      !['note', 'mission'].includes(section) ||
      !['free', 'running', 'success', 'failed', 'obsolete', 'unknown'].includes(status) ||
      (entries[0] ?? null) !== t.latest
    )
      throw Error('Ambiguous or incomplete journal');
    ids.add(id);
    return { id, title: text(t.title), section, status, latest: entries[0] ?? null, entries };
  });
}

// Project an explicit allowlist at the owner boundary, including in assisted
// sessions. A context cannot contain script IDs, command handles or globals.
export function visibleContext(raw: unknown) {
  const r = object(raw);
  const dialog = menu(r.dialog);
  const conversation = count(r.conversation);
  if (!!conversation !== !!dialog) throw Error('Dialogue participant changed');
  return {
    world: text(r.world),
    stateGeneration: count(r.stateGeneration, 1),
    tick: count(r.tick),
    conversation,
    cursor: count(r.cursor),
    dialog,
    currency: currency(r.currency),
    journal: journal(r.journal),
  };
}

export async function readContext(info: LiveInfo, state: GameState, request: Request) {
  if (!info.dialogReceipts || !info.dialogHistory || !info.id)
    throw Error('Update GothicTest.dll for dialogue receipts');
  if (state.menuOpen || state.consoleOpen || state.characterScreenOpen || state.journalScreen)
    throw Error('Dialogue context obscured by another screen');
  const raw = await request('sense context');
  const sample = visibleContext(raw);
  if (
    sample.world !== state.world ||
    !sample.world ||
    !!sample.dialog !== !!state.dialog ||
    sample.tick !== state.frame ||
    sample.stateGeneration !== state.stateGeneration
  )
    throw Error('Stale dialogue frame or generation');
  return {
    ...sample,
    sessionId: info.id,
    pid: info.pid,
    profile: info.profile,
    sampledAt: Date.now(),
    observationId: randomUUID(),
  };
}

export type DialogContext = Awaited<ReturnType<typeof readContext>>;
