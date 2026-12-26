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
  const send = await connectLive(matches[0]?.name ?? name);
  if (pid && ((await send('info')) as LiveInfo).id !== matches[0]?.id)
    throw Error('Live session changed');
  if (op === 'send') return print(await send(args.join(' ')));
  print(await send('info'));
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    for await (const line of input) {
      const command = line.trim();
      if (!command) continue;
      if (command === 'detach') break;
      try {
        print(await send(command));
      } catch (error) {
        print({ error: message(error) });
      }
      if (command === 'quit') break;
    }
  } finally {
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
