import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { message } from '../errors.ts';

export interface LiveInfo {
  name: string;
  profile: string;
  headed: boolean;
  pid: number;
  window: number;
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
  handle: (command: string) => Promise<unknown>,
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
  async function respond(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Connection', 'close');
    try {
      if (req.method !== 'POST' || req.url !== '/' || req.headers.authorization !== token)
        throw Error('Invalid live request');
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) throw Error('Command too long');
      }
      const result = await handle(body);
      res.end(JSON.stringify({ result }));
    } catch (error) {
      res.end(JSON.stringify({ error: message(error) }));
    }
  }
  server.setTimeout(10000);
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
    server.close();
    await Promise.all([release(path, token), release(lock, token)]);
  };
}

export async function connectLive(name: string) {
  const { token } = await read(record(name)).catch(() => {
    throw Error('Unknown live session: ' + name);
  });
  // Pin a connection to one launch. A replacement with the same name must
  // never receive a pending command, including a delayed quit or follow.
  return (command: string, timeout = 5000) =>
    new Promise<unknown>((resolve, reject) => {
      const req = request(
        {
          socketPath: socket(token),
          method: 'POST',
          path: '/',
          agent: false,
          headers: { authorization: token },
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
