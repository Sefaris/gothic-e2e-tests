import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { message } from '../errors.ts';
import { connectLive, listSessions, type LiveInfo } from './ipc.ts';
import { runLive } from './owner.ts';

function print(value: unknown) {
  console.log(JSON.stringify(value));
}

export async function liveClient([op, name, ...args]: string[]) {
  if (op === 'sessions' && !name) return print(await listSessions());
  if (!name || op === 'sessions' || (op === 'send' ? !args.length : args.length > 0))
    throw Error('Expected sessions, send NAME COMMAND or attach NAME');
  const pid = /^pid:(\d+)$/i.exec(name);
  const matches = pid ? (await listSessions()).filter((s) => s.pid === Number(pid[1])) : [];
  if (pid && matches.length !== 1) throw Error('Expected one live session for ' + name);
  const wait = op === 'send' && args[0] === 'sequence' && args[1] === '--wait';
  const send = await connectLive(matches[0]?.name ?? name, op === 'attach' || wait);
  if (pid && ((await send('info')) as LiveInfo).id !== matches[0]?.id)
    throw Error('Live session changed');
  if (op === 'send') {
    if (wait) args.splice(1, 1);
    // Expand a local file only in the invoking CLI, never in the game host.
    if (args[0] === 'sequence' && args.length === 2 && args[1]?.startsWith('@')) {
      const data = await readFile(args[1].slice(1), 'utf8');
      if (data.length > 65536) throw Error('Sequence file too large');
      args[1] = JSON.stringify(JSON.parse(data.replace(/^\uFEFF/, '')));
    }
    const command = args.join(' ');
    if (wait) {
      let interrupted = false;
      const abort = () => {
        interrupted = true;
      };
      process.once('SIGINT', abort);
      process.once('SIGTERM', abort);
      try {
        const { actionId } = (await send(command)) as { actionId: string };
        for (;;) {
          if (!interrupted) await delay(100);
          const result = (await send((interrupted ? 'cancel ' : 'action status ') + actionId)) as {
            status: string;
          };
          if (result.status !== 'running') return print(result);
        }
      } finally {
        process.off('SIGINT', abort);
        process.off('SIGTERM', abort);
        send.close();
      }
    }
    if (!/^observe\s+subscribe\b/i.test(command)) return print(await send(command));
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once('SIGINT', abort);
    try {
      await send.subscribe(command, controller.signal, print);
    } finally {
      process.off('SIGINT', abort);
    }
    return;
  }
  print(await send('info'));
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let stream: AbortController | undefined;
  const close = () => input.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  try {
    for await (const line of input) {
      const command = line.trim();
      if (!command) continue;
      if (command === 'detach') break;
      try {
        if (/^observe\s+subscribe\b/i.test(command)) {
          stream?.abort();
          stream = new AbortController();
          void send
            .subscribe(command, stream.signal, (view) => print({ event: 'observe', ...view }))
            .catch((error) => print({ error: message(error) }));
          continue;
        }
        if (command === 'observe unsubscribe') {
          stream?.abort();
          stream = undefined;
          print({ subscribed: false });
          continue;
        }
        print(await send(command));
      } catch (error) {
        print({ error: message(error) });
      }
      if (command === 'quit') break;
    }
  } finally {
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
    stream?.abort();
    send.close();
    input.close();
  }
}

export async function liveServer(name: string, options: Parameters<typeof runLive>[1]) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    await runLive(name, options, controller.signal, print);
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
