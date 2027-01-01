import { messages } from '../i18n/index.ts';
import { connectLive, listSessions, type LiveInfo } from '../live/ipc.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { captures, gameOptions, pickDirectory } from '../project/settings.ts';

import { html } from './html.ts';
import { message } from '../errors.ts';
import type { Studio } from './controller.ts';
import type { Report } from '../execution/report.ts';

export async function saveReport(folder: string, report: Report): Promise<void> {
  await writeFile(join(folder, 'report.html'), await html(report));
}

// Video players seek through a recording with single byte-range requests.
async function streamVideo(path: string, range: string | undefined, res: ServerResponse) {
  const { size } = await stat(path);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', path.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4');
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0,
    end = size - 1;
  if (match && (match[1] || match[2])) {
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    if (start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      return;
    }
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.setHeader('Content-Length', end - start + 1);
  await pipeline(createReadStream(path, { start, end }), res);
}

export async function serve(studio: Studio) {
  const base = '/' + randomBytes(18).toString('hex') + '/';
  let picking = false;
  const server = createServer((req, res) => {
    void respond(req, res).catch((error) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message(error));
    });
  });
  server.once('close', () => studio.live?.abort.abort());
  async function respond(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    function send(body: string | Buffer, type = 'application/json') {
      res.setHeader('Content-Type', type + (type === 'image/png' ? '' : '; charset=utf-8'));
      res.end(body);
    }
    if (!req.url) {
      res.writeHead(400).end();
      return;
    }
    const language = studio.options?.language ?? 'en';
    const t = messages(language);
    const route = req.url.slice(base.length);
    if (req.url.startsWith(base) && 'http://' + req.headers.host === origin) {
      if (req.method === 'GET') {
        if (!route) {
          try {
            return send(await html(undefined, language), 'text/html');
          } catch (error) {
            res.writeHead(500).end(message(error));
            return;
          }
        }
        if (route === 'report') return send(JSON.stringify(studio.report));
        if (route === 'live')
          return send(
            JSON.stringify({
              sessions: await listSessions(),
              owner: studio.live?.name,
              starting: !!studio.live && !studio.live.ready,
              error: studio.liveError,
              busy: studio.active,
            }),
          );
        if (route === 'settings') return send(JSON.stringify(await studio.settings()));
        const match = route.match(/^runs\/(\d+)\/(report\.html|\d+-\d+-[\w-]+\.(?:png|mp4|m4a))$/);
        if (match) {
          const run = Number(match[1]),
            file = match[2]!;
          const archive = studio.archives.get(run);
          const active = run === studio.report.run && studio.folder;
          const allowed = archive
            ? file === 'report.html' || archive.media.has(file)
            : active &&
              studio.report.tests.some((t) =>
                t.steps.some(
                  (s) => s.image === file || s.diagnosticImage === file || s.video === file,
                ),
              );
          if (allowed) {
            try {
              const path = join(archive?.folder ?? studio.folder, file);
              if (file.endsWith('.mp4') || file.endsWith('.m4a'))
                return await streamVideo(path, req.headers.range, res);
              const bytes = await readFile(path);
              return send(bytes, file === 'report.html' ? 'text/html' : 'image/png');
            } catch {
              /* missing */
            }
          }
        }
      } else if (req.method === 'POST' && req.headers.origin === origin) {
        const [action, line, fileIndex] = route.split('/');
        if (route === 'close' && (!studio.active || studio.live)) {
          server.close();
          return send('true');
        }
        if (['start', 'reload', 'settings', 'pick', 'options', 'bridge', 'live'].includes(route)) {
          try {
            if (route === 'reload') {
              if (await studio.reload()) return send('true');
            } else {
              let data = '';
              req.setEncoding('utf8');
              for await (const chunk of req) {
                if (data.length + chunk.length > 65536) throw Error('Request too large');
                data += chunk;
              }
              const body: unknown = JSON.parse(data);
              if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error(t.badJson);
              if (route === 'settings') return send(JSON.stringify(await studio.configure(body)));
              const input = body as Record<string, unknown>;
              if (route === 'live') {
                if (input.action === 'start') return send(JSON.stringify(studio.startLive(input)));
                if (
                  input.action === 'cancel' &&
                  studio.live &&
                  !studio.live.ready &&
                  input.name === studio.live.name
                ) {
                  studio.live.abort.abort();
                  return send('true');
                }
                const { name, id, command } = input;
                if (
                  input.action !== 'send' ||
                  typeof name !== 'string' ||
                  typeof command !== 'string' ||
                  !command ||
                  command.length > 16384
                )
                  throw Error(t.badOptions);
                const client = await connectLive(name);
                const info = (await client('info')) as LiveInfo;
                if (info.id !== id) throw Error(t.conflict);
                return send(JSON.stringify(await client(command)));
              }
              if (route === 'options' || route === 'bridge') {
                const { game, profile, engine = 'auto' } = input;
                if (
                  typeof game !== 'string' ||
                  typeof profile !== 'string' ||
                  (engine !== 'auto' && engine !== 'g1' && engine !== 'g2')
                )
                  throw Error(t.badOptions);
                if (route === 'bridge') {
                  return send(
                    JSON.stringify(await studio.installBridge({ game, profile, engine })),
                  );
                }
                return send(
                  JSON.stringify(
                    await gameOptions(
                      studio.options.config,
                      { game, profile, engine },
                      language,
                      studio.options.settings.requiredFiles,
                    ),
                  ),
                );
              }
              if (route === 'pick') {
                if (typeof input.initial !== 'string') throw Error(t.badPath);
                if (studio.active || picking) throw Error(t.wait);
                picking = true;
                try {
                  return send(
                    JSON.stringify(
                      await pickDirectory(studio.options.config, input.initial, language),
                    ),
                  );
                } finally {
                  picking = false;
                }
              }
              const { ids, mode, screenshots, headed, skipDialogs } = input;
              const capture = captures.find((value) => value === screenshots);
              if (
                capture &&
                (mode === 'run' || mode === 'debug' || mode === 'play') &&
                Array.isArray(ids) &&
                ids.every(Number.isSafeInteger) &&
                (headed === undefined || typeof headed === 'boolean') &&
                (skipDialogs === undefined || typeof skipDialogs === 'boolean') &&
                studio.start(ids, mode, capture, headed, skipDialogs)
              )
                return send('true');
            }
            res.writeHead(409).end(t.conflict);
          } catch (error) {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message(error));
          }
          return;
        }
        if (action && studio.control(action, Number(line), Number(fileIndex ?? 0)))
          return send('true');
      }
    }
    res.writeHead(404).end();
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Studio failed to bind a local port');
  const origin = 'http://127.0.0.1:' + address.port;
  return {
    url: origin + base,
    close: () => server.close(),
    onClose: (callback: () => void) => server.once('close', callback),
  };
}
