import { message } from '../errors.ts';
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Connection } from './connection.ts';

interface FaultLocation {
  address: string;
  module: string | null;
  offset: string | null;
}

export interface Shutdown {
  status: 'passed' | 'failed';
  lastCommand?: string;
  lastResponse?: Connection['lastResponse'];
  quit: 'not-sent' | 'sent' | 'acknowledged';
  quitError?: string;
  exitPhase: 'before-quit' | 'without-quit' | 'after-send' | 'after-ack';
  afterAckMs?: number;
  exitCode: number | null;
  exitHex?: string;
  forced: boolean;
  timedOut?: boolean;
  shutdownTimeout?: number;
  fault?: FaultLocation & {
    stackCandidates: FaultLocation[];
    operation: string;
    target: string;
    thread: number;
    minidump?: string;
  };
  error?: string;
}

const hex = (n: number) => '0x' + (n >>> 0).toString(16).padStart(8, '0');

async function readFault(path: string, dump?: string) {
  // Three DWORDs, then the instruction and eight possible x86 return
  // addresses. Each location has two DWORDs and a WCHAR[MAX_PATH] basename.
  const file = await open(path, 'r');
  try {
    const data = Buffer.alloc(12 + 9 * 528);
    if ((await file.read(data)).bytesRead !== data.length) return;
    const location = (at: number): FaultLocation => {
      const address = data.readUInt32LE(at);
      const base = data.readUInt32LE(at + 4);
      return {
        address: hex(address),
        module: data.toString('utf16le', at + 8, at + 528).split('\0')[0] || null,
        offset: base ? hex(address - base) : null,
      };
    };
    const stackCandidates: FaultLocation[] = [];
    for (let at = 12 + 528; at < data.length && data.readUInt32LE(at); at += 528)
      stackCandidates.push(location(at));
    const op = data.readUInt32LE(0);
    return {
      ...location(12),
      stackCandidates,
      operation: op === 0 ? 'read' : op === 1 ? 'write' : op === 8 ? 'execute' : 'unknown',
      target: hex(data.readUInt32LE(4)),
      thread: data.readUInt32LE(8),
      ...(dump && (await stat(dump).catch(() => null))?.size && { minidump: basename(dump) }),
    };
  } finally {
    await file.close();
  }
}

export class ShutdownError extends Error {
  readonly shutdown: Shutdown;
  constructor(details: Shutdown) {
    super(details.error);
    this.shutdown = details;
  }
}

// Keep the last game exchange separate from the shutdown handshake. A successful
// write only queues bytes. Only the bridge's true response confirms receipt.
export async function shutdown(
  connection: Connection,
  exit: Promise<number | null>,
  kill: () => boolean,
  cleanup: () => Promise<void>,
  options: { exited?: boolean; fault?: string; dump?: string; shutdownTimeout?: number } = {},
): Promise<Shutdown> {
  const { lastCommand, lastResponse } = connection;
  const result: Shutdown = {
    status: 'passed',
    ...(lastCommand && { lastCommand }),
    ...(lastResponse && { lastResponse }),
    quit: 'not-sent',
    exitPhase: options.exited ? 'before-quit' : 'without-quit',
    exitCode: null,
    forced: false,
  };
  let acknowledged: number | undefined;
  if (!options.exited) {
    try {
      if ((await connection.request('quit', 2000)) === true) {
        result.quit = 'acknowledged';
        result.exitPhase = 'after-ack';
        acknowledged = performance.now();
      } else result.quitError = 'Invalid quit response';
    } catch (error) {
      result.quitError = message(error);
    }
    if (result.quit !== 'acknowledged' && connection.lastCommand === 'quit') {
      result.quit = 'sent';
      result.exitPhase = 'after-send';
    }
  }
  connection.fail(Error('Session closed'));
  const timeout = options.shutdownTimeout ?? 8000;
  const timer = setTimeout(() => {
    result.timedOut = true;
    result.shutdownTimeout = timeout;
    result.forced = kill();
  }, timeout);
  const code = await exit.finally(() => clearTimeout(timer));
  if (acknowledged !== undefined) result.afterAckMs = Math.round(performance.now() - acknowledged);
  result.exitCode = code;
  if (code !== null) result.exitHex = '0x' + (code >>> 0).toString(16);
  const errors = [];
  if (result.timedOut)
    errors.push(
      'Game shutdown timed out after ' + timeout + ' ms' + (result.forced ? ' (forced exit)' : ''),
    );
  if (code !== 0 && !(result.timedOut && code === null)) {
    const hex = result.exitHex ? ' (' + result.exitHex + ')' : '';
    errors.push('Abnormal game exit: ' + code + hex);
    if (code !== null && code >>> 0 === 0xc0000005 && options.fault) {
      const fault = await readFault(options.fault, options.dump).catch(() => undefined);
      if (fault) {
        result.fault = fault;
        errors.push(
          [fault.module, fault.address, fault.operation, fault.target, fault.minidump]
            .filter(Boolean)
            .join(' · '),
        );
      }
    }
  }
  try {
    await cleanup();
  } catch (error) {
    errors.push(message(error));
  }
  if (errors.length) {
    result.status = 'failed';
    result.error = errors.join('\n');
    throw new ShutdownError(result);
  }
  return result;
}
