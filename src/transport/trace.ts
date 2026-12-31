import { appendFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

type Source = 'bridge' | 'client' | 'observation-sample';
type TraceMode = 'summary' | 'raw';

export interface WireTrace {
  sent: boolean;
  received: boolean;
  response?: unknown;
  imageBytes?: number;
}

interface Options {
  fair?: boolean;
  file: string;
  alias: string;
  session: string;
  mode: TraceMode;
  maxBytes?: number;
  rotations?: number;
  maxPending?: number;
  warn?: (message: string) => void;
}

const secret =
  /(?:password|passwd|authorization|credential|secret|token|api[_-]?key|session[_-]?key|cookie|private[_-]?key)/i;
const limit = 16 * 1024;

function redactText(value: string) {
  // Protocol payloads contain game text, never HTTP headers. Still redact
  // credential-shaped content and local paths before it reaches disk.
  if (secret.test(value) || /\bBearer\s+\S+/i.test(value)) return '[redacted]';
  return value
    .replace(/(?:[A-Za-z]:[\\/]|(?:\/(?:Users|home)\/))[^ \r\n"']+/g, '[local-path]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(
      /\b(?:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{16,})\b/g,
      '[redacted]',
    )
    .slice(0, 2048);
}

function safeCommand(command: string | null) {
  if (command === null) return null;
  command = command.trim();
  if (/^sequence\s/i.test(command)) return 'sequence [plan]';
  // Free-form console/typing and arbitrary command card labels are not needed
  // to correlate the input event. Do not retain their text.
  if (/^(?:type|text|console|commandcard|overlay|chat|say|eval|exec)\b/i.test(command))
    return command.split(/\s/, 1)[0] + ' [redacted-text]';
  return redactText(command);
}

function compact(value: unknown, raw: boolean): { value: unknown; truncated: boolean } {
  let budget = 160;
  let truncated = false;
  const keys = new Set([
    'status',
    'reason',
    'error',
    'receiptId',
    'actionId',
    'checkpointId',
    'replayId',
    'restored',
    'generationChanged',
    'requestId',
    'world',
    'tick',
    'frame',
    'observationId',
    'stateGeneration',
    'sessionId',
    'hero',
    'hp',
    'hpMax',
    'maxHp',
    'xp',
    'mana',
    'level',
    'x',
    'y',
    'z',
    'dialog',
    'options',
    'choices',
    'choice',
    'id',
    'instance',
    'name',
    'selected',
    'selectedId',
    'text',
    'title',
    'active',
    'open',
    'menu',
    'nearby',
    'npcs',
    'items',
    'mobs',
    'position',
    'pos',
    'distance',
    'inventory',
    'quests',
    'receipt',
    'receipts',
    'result',
    'success',
    'accepted',
    'skipped',
    'count',
    'amount',
    'protocol',
    'live',
    'pid',
    'phase',
    'navigation',
    'action',
  ]);
  function visit(input: unknown, depth: number): unknown {
    if (--budget < 0 || depth > 7) {
      truncated = true;
      return null;
    }
    if (input === null || typeof input === 'boolean' || typeof input === 'number') return input;
    if (typeof input === 'string') {
      if (input.length > 2048) truncated = true;
      return redactText(input);
    }
    if (Buffer.isBuffer(input) || ArrayBuffer.isView(input)) {
      return { binaryBytes: input.byteLength };
    }
    if (Array.isArray(input)) {
      const n = Math.min(input.length, 20, Math.max(0, budget));
      if (n !== input.length) truncated = true;
      return input.slice(0, n).map((child) => visit(child, depth + 1));
    }
    if (input && typeof input === 'object') {
      const output: Record<string, unknown> = Object.create(null);
      for (const [key, child] of Object.entries(input)) {
        if (budget <= 0) {
          truncated = true;
          break;
        }
        if (secret.test(key)) {
          output['[redacted-field]'] = true;
          continue;
        }
        if (!raw && !keys.has(key)) continue;
        if (key === 'path' || key === 'file' || key === 'game' || key === 'folder') continue;
        const cleanKey = redactText(key);
        output[cleanKey] = visit(child, depth + 1);
      }
      return output;
    }
    return null;
  }
  const clean = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(clean)) > limit)
    return { value: { omitted: 'payload-limit' }, truncated: true };
  return { value: clean, truncated };
}

function kind(command: string | null) {
  if (command === null) return 'startup';
  if (
    /^(?:observe|nearby|inspect|raycast|state|get_state|snapshot|actions|info|shot|global|flags? get|quest_state)\b/i.test(
      command,
    )
  )
    return 'read';
  if (
    /^sense (?:scan|dialog|history|inspect|graph|ranged|spell|loot|journal|access|passage|context|state|checkpoint status)\b/i.test(
      command,
    )
  )
    return 'read';
  if (
    /^(?:advance|key|keydown|keyup|releasekeys|face|mousemove|mousewheel|menu|quit|load|save|newgame|move|turn|interact|attack|block|skip|sequence|cancel|stop|navigate|follow|sense (?:choose|skip))\b/i.test(
      command,
    )
  )
    return 'action';
  return 'unknown';
}

/** Per-owner bounded, serial async JSONL writer. Never awaits filesystem I/O
 * inside a bridge request. No IPC headers, tokens, pixels or binary payloads. */
export class TransportTrace {
  #action: (() => string | null) | undefined;
  bindAction(read: () => string | null) {
    this.#action = read;
  }

  navigation(actionId: string, tick: number, event: 'begin' | 'step' | 'end', details: object) {
    try {
      const clean = compact(details, true);
      this.#enqueue({
        traceVersion: 1,
        source: 'navigation',
        kind: 'action',
        event,
        alias: this.#options.alias,
        session: this.#options.session,
        sequence: ++this.#sequence,
        time: new Date().toISOString(),
        actionId,
        tick,
        summary: clean.value,
        truncated: clean.truncated,
      });
    } catch {
      this.#fail();
    }
  }
  readonly #options: Options;
  readonly #maxBytes: number;
  readonly #rotations: number;
  readonly #maxPending: number;
  #sequence = 0;
  #bytes = 0;
  #pending = 0;
  #dropped = 0;
  #disabled = false;
  #tail = Promise.resolve();

  constructor(options: Options) {
    this.#options = options;
    this.#maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    this.#rotations = options.rotations ?? 3;
    this.#maxPending = options.maxPending ?? 512;
  }

  #fail() {
    this.#disabled = true;
    try {
      this.#options.warn?.('Live transport tracing stopped: write failed');
    } catch {
      // Diagnostic output must never affect the game.
    }
  }

  async #write(line: string) {
    const bytes = Buffer.byteLength(line);
    if (this.#bytes && this.#bytes + bytes > this.#maxBytes) {
      const { file } = this.#options;
      if (this.#rotations) {
        await rm(file + '.' + this.#rotations, { force: true });
        for (let n = this.#rotations - 1; n >= 1; n--) {
          await rename(file + '.' + n, file + '.' + (n + 1)).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
            },
          );
        }
        await rename(file, file + '.1');
      } else await rm(file, { force: true });
      this.#bytes = 0;
    }
    await appendFile(this.#options.file, line, { encoding: 'utf8', mode: 0o600 });
    this.#bytes += bytes;
  }

  #enqueue(row: Record<string, unknown>) {
    if (this.#disabled) return;
    if (this.#pending >= this.#maxPending) {
      this.#dropped++;
      return;
    }
    const gap = this.#dropped;
    this.#dropped = 0;
    const line = JSON.stringify(row) + '\n';
    this.#pending++;
    this.#tail = this.#tail
      .then(async () => {
        if (this.#disabled) return;
        if (gap) {
          await this.#write(
            JSON.stringify({
              traceVersion: 1,
              source: 'trace',
              alias: this.#options.alias,
              session: this.#options.session,
              event: 'gap',
              dropped: gap,
              time: new Date().toISOString(),
            }) + '\n',
          );
        }
        await this.#write(line);
      })
      .catch(() => this.#fail())
      .finally(() => {
        this.#pending--;
      });
  }

  async close() {
    await this.#tail;
    if (this.#dropped && !this.#disabled) {
      const dropped = this.#dropped;
      this.#dropped = 0;
      this.#enqueue({
        traceVersion: 1,
        source: 'trace',
        alias: this.#options.alias,
        session: this.#options.session,
        event: 'gap',
        dropped,
        time: new Date().toISOString(),
      });
      await this.#tail;
    }
  }

  run<T>(
    source: Source,
    command: string | null,
    operation: () => Promise<T>,
    wire?: WireTrace,
  ): Promise<T> {
    if (this.#disabled) return operation();
    const meta = {
      ...(source === 'bridge' && this.#action && { activeActionId: this.#action() }),
      traceVersion: 1,
      source,
      alias: this.#options.alias,
      session: this.#options.session,
      requestId: randomUUID(),
      sequence: ++this.#sequence,
      kind: kind(command),
      command: safeCommand(command),
      commandTruncated: (command?.length ?? 0) > 2048,
    };
    const started = performance.now();
    const startTime = new Date().toISOString();
    try {
      this.#enqueue({ ...meta, event: 'request', time: startTime });
    } catch {
      this.#fail();
    }
    const end = (transport: 'ok' | 'error', result: unknown) => {
      try {
        // Bridge payloads precede fair filtering. Never persist them, even in raw mode.
        const hidden = this.#options.fair && source === 'bridge';
        const payload = hidden
          ? { status: 'withheld-before-fair-filter' }
          : wire && 'response' in wire
            ? wire.response
            : result;
        const summary = compact(payload, false);
        const raw = this.#options.mode === 'raw' ? compact(payload, true) : null;
        this.#enqueue({
          ...meta,
          event: 'response',
          startTime,
          time: new Date().toISOString(),
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          transport,
          ...(wire && {
            sent: wire.sent,
            received: wire.received,
            imageBytes: wire.imageBytes ?? 0,
          }),
          summary: summary.value,
          raw: raw?.value ?? null,
          truncated: summary.truncated || (raw?.truncated ?? false),
          ...(transport === 'error' && {
            error: hidden
              ? 'Bridge error'
              : redactText(result instanceof Error ? result.message : String(result)),
          }),
        });
      } catch {
        this.#fail();
      }
    };
    const failure = (error: unknown): never => {
      end('error', error);
      throw error;
    };
    try {
      return operation().then((result) => {
        end('ok', result);
        return result;
      }, failure);
    } catch (error) {
      return Promise.reject(error).catch(failure);
    }
  }
}
