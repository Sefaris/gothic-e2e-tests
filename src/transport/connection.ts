import type { Duplex } from 'node:stream';
import { isUtf8 } from 'node:buffer';
import type { GameEncoding } from '../i18n/index.ts';
import { png } from './png.ts';
import type { TransportTrace, WireTrace } from './trace.ts';

interface Pending {
  command: string | null;
  wire?: WireTrace;
  buffers: Buffer[];
  length: number;
  size?: number;
  end: number;
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

export class Connection {
  readonly #encoding: GameEncoding;

  readonly #trace: TransportTrace | undefined;

  constructor(encoding: GameEncoding = 'auto', trace?: TransportTrace) {
    this.#trace = trace;
    this.#encoding = encoding;
  }

  #decode(body: Buffer): string {
    // Protocol 1 is UTF-8. Older plugins can leak ANSI bytes into individual
    // strings. Decode those fields only, after reassembling the entire frame.
    if (isUtf8(body)) return body.toString('utf8');
    if (this.#encoding === 'auto')
      throw Error(
        'Invalid UTF-8 in game text. Select a game encoding in Studio or use --game-encoding',
      );
    const decoder = new TextDecoder(this.#encoding);
    const parts: string[] = [];
    let start = 0;
    for (let i = 0; i <= body.length; i++) {
      if (i !== body.length && body[i] !== 0x22) continue;
      const field = body.subarray(start, i);
      parts.push(isUtf8(field) ? field.toString('utf8') : decoder.decode(field));
      start = i + 1;
    }
    return parts.join('"');
  }

  lastCommand?: string;
  lastResponse?: { command: string | null; json: string; imageBytes: number };
  #pending: Pending | null = null;
  #error?: Error;
  #socket?: Duplex;

  attach(socket: Duplex): void {
    if (this.#error || this.#socket) {
      socket.destroy();
      return;
    }
    this.#socket = socket;
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.fail(Error('GothicTest disconnected')));
    socket.on('data', (data: Buffer) => {
      const current = this.#pending;
      if (!current) return this.fail(Error('Unexpected message'));
      current.buffers.push(data);
      current.length += data.length;
      if (current.length < 8) return;
      if (!current.size) {
        const head = Buffer.concat(current.buffers, 8);
        const jsonSize = head.readUInt32LE(),
          imageSize = head.readUInt32LE(4);
        if (!jsonSize || jsonSize > 4194304 || imageSize > 67108864)
          return this.fail(Error('Invalid message size'));
        current.end = 8 + jsonSize;
        current.size = current.end + imageSize;
      }
      if (current.length < current.size) return;
      if (current.length !== current.size) return this.fail(Error('Unexpected trailing data'));
      this.#pending = null;
      clearTimeout(current.timer);
      if (current.wire) current.wire.received = true;
      try {
        const bytes = Buffer.concat(current.buffers);
        const json = this.#decode(bytes.subarray(8, current.end));
        const value: unknown = JSON.parse(json);
        if (current.wire) {
          current.wire.response = value;
          current.wire.imageBytes = bytes.length - current.end;
        }
        // Keep only a bounded preview, never a reference to screenshot pixels.
        this.lastResponse = {
          command: current.command,
          json: json.length > 512 ? json.slice(0, 512) + '…' : json,
          imageBytes: bytes.length - current.end,
        };
        if (value && typeof value === 'object' && 'error' in value)
          throw Error(String(value.error));
        current.resolve(
          current.end === bytes.length ? value : png(value, bytes.subarray(current.end)),
        );
      } catch (error) {
        current.reject(error);
      }
    });
  }

  fail(error: Error): void {
    this.#error ??= error;
    if (this.#pending) {
      clearTimeout(this.#pending.timer);
      this.#pending.reject(this.#error);
      this.#pending = null;
    }
    this.#socket?.destroy();
  }

  request(command: string | null, timeout = 30000): Promise<unknown> {
    if (this.#trace) {
      const wire: WireTrace = { sent: false, received: false };
      return this.#trace.run('bridge', command, () => this.#request(command, timeout, wire), wire);
    }
    return this.#request(command, timeout);
  }

  #request(command: string | null, timeout: number, wire?: WireTrace): Promise<unknown> {
    if (this.#error) return Promise.reject(this.#error);
    if (this.#pending) return Promise.reject(Error('Await the previous operation first'));
    const socket = this.#socket;
    if (command && !socket) return Promise.reject(Error('GothicTest not connected'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(Error('Timeout: ' + (command || 'GothicTest startup'))),
        timeout,
      );
      this.#pending = {
        command,
        resolve,
        reject,
        timer,
        buffers: [],
        length: 0,
        end: 0,
        ...(wire && { wire }),
      };
      try {
        if (command && socket) {
          socket.write(command + '\n');
          if (wire) wire.sent = true;
          this.lastCommand = command;
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : Error(String(error)));
      }
    });
  }
}
