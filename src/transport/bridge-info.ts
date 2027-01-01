import { randomUUID } from 'node:crypto';
import type { BridgeInfo } from '../api/npc-frame.ts';

export function bridgeInfo(hello: unknown, live: boolean): BridgeInfo {
  if (!hello || typeof hello !== 'object' || !('protocol' in hello) || hello.protocol !== 1)
    throw Error('Incompatible GothicTest.dll');
  const version = 'bridgeVersion' in hello ? hello.bridgeVersion : null;
  return {
    protocol: 1,
    bridgeVersion: typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null,
    npcFrame: !live && 'npcFrame' in hello && hello.npcFrame === 1 ? 1 : null,
    appearance: 'appearance' in hello && hello.appearance === 1 ? 1 : null,
    ...('testFixture' in hello && hello.testFixture === 1 && { testFixture: 1 as const }),
    sessionId: randomUUID(),
  };
}
