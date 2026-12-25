import type { Duplex } from 'node:stream';
import { png } from './png.ts';

interface Pending {
  command: string | null;
  buffers: Buffer[];
  length: number;
  size?: number;
  end: number;
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

export class Connection {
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
      try {
        const bytes = Buffer.concat(current.buffers);
        const json = bytes.toString('utf8', 8, current.end);
        const value: unknown = JSON.parse(json);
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
    if (this.#error) return Promise.reject(this.#error);
    if (this.#pending) return Promise.reject(Error('Await the previous operation first'));
    const socket = this.#socket;
    if (command && !socket) return Promise.reject(Error('GothicTest not connected'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(Error('Timeout: ' + (command || 'GothicTest startup'))),
        timeout,
      );
      this.#pending = { command, resolve, reject, timer, buffers: [], length: 0, end: 0 };
      try {
        if (command && socket) {
          socket.write(command + '\n');
          this.lastCommand = command;
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : Error(String(error)));
      }
    });
  }
}
