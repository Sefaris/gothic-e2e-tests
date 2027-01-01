import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { Agent, createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { message } from '../errors.ts';
import { subscription, type Observation } from './perception.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';

export interface LiveInfo {
  protocol?: 1;
  bridgeVersion?: string | null;
  appearance?: 1 | null;
  name: string;
  profile: string;
  headed: boolean;
  pid: number;
  window: number;
  gameActions: boolean;
  perception?: boolean;
  maneuvers?: boolean;
  passages?: boolean;
  combatEvents?: boolean;
  attackIds?: boolean;
  combatCursor?: boolean;
  commandCards?: boolean;
  saveSlots?: boolean;
  mobInteraction?: boolean;
  documentModal?: boolean;
  lootSource?: 1;
  worldView?: 1;
  publicModal?: 1;
  liveShot?: boolean;
  debugOverlay?: boolean;
  localWaypoints?: boolean;
  localGeometry?: boolean;
  fairMotor?: boolean;
  physicalMouse?: boolean;
  virtualPointer?: 1;
  testFixture?: 1;
  navigationCards?: boolean;
  dialogHistory?: boolean;
  dialogReceipts?: boolean;
  liveJournal?: boolean;
  liveInventoryCursor?: boolean;
  combatWatch?: boolean;
  combatPreContact?: boolean;
  playerActions?: boolean;
  policy?: 'fair' | 'assisted';
  fullWayNet?: boolean;
  showCommands?: boolean;
  traceFile?: string;
  world: string;
  id: string;
}

export function sessionName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(value))
    throw Error('Expected a session name (1-40 letters, digits, _ or -)');
  return value.toLowerCase();
}

const directory = () => process.env.GOTHIC_TEST_LIVE_DIR || join(homedir(), '.gothic-e2e', 'live');
const record = (name: string) => join(directory(), 'session-' + sessionName(name) + '.json');
function socket(token: string) {
  const id = createHash('sha256').update(token).digest('hex').slice(0, 32);
  return process.platform === 'win32'
    ? '\\\\.\\pipe\\GothicE2E-' + id
    : join(directory(), id + '.sock');
}

async function read(path: string) {
  const data = JSON.parse(await readFile(path, 'utf8'));
  if (
    !Number.isSafeInteger(data?.owner) ||
    data.owner < 1 ||
    typeof data.token !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(data.token)
  )
    throw Error('Invalid live session record');
  return data as { owner: number; token: string };
}

// Reserve both the session name and the installation before launching Union.
// Never take over a record just because a busy game did not answer in time.
async function reserve(path: string, token: string) {
  const save = () =>
    writeFile(path, JSON.stringify({ owner: process.pid, token }), { flag: 'wx', mode: 0o600 });
  try {
    await save();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const previous = await read(path);
    try {
      process.kill(previous.owner, 0);
      throw Error('Live session name or game copy already in use', { cause: error });
    } catch (reason) {
      if ((reason as NodeJS.ErrnoException).code !== 'ESRCH') throw reason;
    }
    await release(path, previous.token);
    await save();
  }
}

async function release(path: string, token: string) {
  if ((await read(path)).token === token) await unlink(path);
}

export async function publish(
  name: string,
  game: string,
  handle: (command: string, sample?: boolean) => Promise<unknown>,
) {
  const token = randomUUID();
  const path = record(name);
  const root = await realpath(game);
  const hash = createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .digest('hex');
  const lock = join(directory(), 'copy-' + hash + '.json');
  await mkdir(directory(), { recursive: true, mode: 0o700 });
  const server = createServer({ headersTimeout: 5000, requestTimeout: 5000 }, (req, res) => {
    void respond(req, res);
  });
  const streams = new Set<ServerResponse>();
  async function stream(command: string, res: ServerResponse) {
    const { query, interval } = subscription(command);
    if (streams.size >= 4) throw Error('Live subscription limit reached');
    let previous = '',
      last = 0;
    streams.add(res);
    res.setHeader('Content-Type', 'application/x-ndjson');
    try {
      while (!res.destroyed && !res.writableEnded) {
        const start = performance.now();
        if (!res.writableNeedDrain) {
          const value = (await handle(query, true)) as Observation;
          const key = JSON.stringify({ ...value, tick: undefined });
          if (key !== previous || start - last >= 2000) {
            res.write(JSON.stringify({ result: value }) + '\n');
            previous = key;
            last = start;
          }
        }
        await delay(Math.max(0, interval - (performance.now() - start)));
      }
    } finally {
      streams.delete(res);
    }
  }
  // An attached controller owns only the actions it starts. A dropped
  // connection must not cancel a newer action started from a different client.
  const leases = new WeakMap<IncomingMessage['socket'], { id: string }>();
  const cancel = (id: string) => void handle('cancel ' + id).catch(() => {});
  async function respond(req: IncomingMessage, res: ServerResponse) {
    const attached = req.headers['x-live-attach'] === '1';
    if (!attached) res.setHeader('Connection', 'close');
    try {
      if (
        req.method !== 'POST' ||
        !['/', '/observe'].includes(req.url ?? '') ||
        req.headers.authorization !== token
      )
        throw Error('Invalid live request');
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 16384 || (body.length > 1024 && !/^sequence\s/i.test(body)))
          throw Error('Command too long');
      }
      if (req.url === '/observe') {
        await stream(body, res);
        return;
      }
      // A load may legitimately spend more than ten seconds inside ZenGin.
      // Keep the accepted request alive for the client's full checkpoint budget.
      if (/^(?:checkpoint\s|newgame$)/i.test(body.trim())) res.setTimeout(125000);
      const result = await handle(body);
      if (attached && startsAction(body)) {
        const id = (result as { actionId?: string })?.actionId;
        if (id) {
          const socket = req.socket;
          const lease = leases.get(socket);
          if (socket.destroyed) cancel(id);
          else if (lease) lease.id = id;
          else {
            const owner = { id };
            leases.set(socket, owner);
            socket.once('close', () => cancel(owner.id));
          }
        }
      }
      res.end(JSON.stringify({ result }));
    } catch (error) {
      res.end(JSON.stringify({ error: message(error) }));
    }
  }
  server.setTimeout(10000);
  server.keepAliveTimeout = 600000;
  await reserve(lock, token);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket(token), resolve);
    });
    await reserve(path, token);
  } catch (error) {
    server.close();
    await release(lock, token);
    throw error;
  }
  return async () => {
    for (const res of streams) res.end();
    server.close();
    await Promise.all([release(path, token), release(lock, token)]);
  };
}

export function startsAction(command: string) {
  return /^(?:virtualmouse|testfixture|sequence|inventory\s+(?:open|close|press)|journal\s+(?:open|close)|draw\s+(?:melee|ranged|spell)|spell\s+(?:select|cycle|cast)|loot\s+(?:open|take)|ranged\s+shoot|combat\s+retreat|escape|navigate|move|turn|attack|block|follow|down|mouse\s+down)\b|^(?:interact\s+\S|item\s+pick\b|(?:dialog\s+)?skip\s+all\b)/i.test(
    command.trim(),
  );
}

/** Pin commands to a launch. Attached clients release their action on disconnect. */
export async function connectLive(name: string, attached = false) {
  const { token } = await read(record(name)).catch(() => {
    throw Error('Unknown live session: ' + name);
  });
  // Pin a connection to one launch. A replacement with the same name must
  // never receive a pending command, including a delayed quit or follow.
  const agent = attached ? new Agent({ keepAlive: true, maxSockets: 1 }) : undefined;
  const send = (
    command: string,
    timeout = /^(?:checkpoint\s|newgame$)/i.test(command.trim())
      ? 120000
      : /^(?:virtualmouse|testfixture)\s/i.test(command.trim())
        ? 10000
        : 5000,
  ) =>
    new Promise<unknown>((resolve, reject) => {
      const req = request(
        {
          socketPath: socket(token),
          method: 'POST',
          path: '/',
          agent: agent ?? false,
          headers: { authorization: token, ...(attached && { 'x-live-attach': '1' }) },
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            body += chunk;
            if (body.length > 4194304) req.destroy(Error('Live response too large'));
          });
          res.on('error', reject);
          res.on('end', () => {
            try {
              const reply = JSON.parse(body);
              if (reply.error) throw Error(reply.error);
              resolve(reply.result);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(timeout, () => req.destroy(Error('Live request timed out')));
      req.end(command);
    });
  async function subscribe(
    command: string,
    signal: AbortSignal,
    onSample: (sample: Observation) => void,
  ) {
    subscription(command);
    const req = request({
      socketPath: socket(token),
      method: 'POST',
      path: '/observe',
      agent: false,
      signal,
      headers: { authorization: token },
    });
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      req.once('response', resolve);
      req.on('error', reject);
    });
    req.setTimeout(8000, () => req.destroy(Error('Live subscription timed out')));
    req.end(command);
    try {
      const res = await response;
      const lines = createInterface({ input: res, crlfDelay: Infinity });
      for await (const line of lines) {
        if (line.length > 4194304) throw Error('Live response too large');
        const reply = JSON.parse(line);
        if (reply.error) throw Error(reply.error);
        onSample(reply.result);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      req.destroy();
    }
  }
  return Object.assign(send, { subscribe, close: () => agent?.destroy() });
}

export async function listSessions(): Promise<LiveInfo[]> {
  const files = await readdir(directory()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const sessions = await Promise.all(
    files.map(async (file) => {
      const match = /^session-([a-z0-9_-]+)\.json$/.exec(file);
      if (!match) return;
      try {
        const send = await connectLive(match[1]!);
        return (await send('info', 600)) as LiveInfo;
      } catch {
        return;
      }
    }),
  );
  return sessions.filter((s): s is LiveInfo => !!s).sort((a, b) => a.name.localeCompare(b.name));
}
