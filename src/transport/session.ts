import type { BridgeInfo } from '../api/npc-frame.ts';
import type { RequiredFiles } from '../project/installation.ts';
import type { Resolution } from '../project/resolution.ts';
import type { EngineSetting } from '../project/engine.ts';
import type { GameEncoding, GameLanguage, Language } from '../i18n/index.ts';
import type { Request } from '../api/types.ts';
import type { Shutdown } from './shutdown.ts';
import type { TransportTrace } from './trace.ts';
import type { Capture, Renderer } from '../project/settings.ts';

export interface Session {
  bridge?: BridgeInfo;
  live?: {
    protocol?: 1;
    bridgeVersion?: string | null;
    appearance?: 1 | null;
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
    physicalMouse?: boolean;
    virtualPointer?: 1;
    testFixture?: 1;
    navigationCards?: boolean;
    dialogHistory?: boolean;
    dialogReceipts?: boolean;
    liveJournal?: boolean;
    liveInventoryCursor?: boolean;
    playerActions?: boolean;
  };
  request: Request;
  close(): Promise<Shutdown | void>;
  play(): Promise<void>;
}

export interface LaunchOptions {
  live?: boolean;
  transportTrace?: TransportTrace;
  allowPhysicalMouse?: boolean;
  virtualPointer?: boolean;
  allowTestFixtures?: boolean;
  game: string;
  folder?: string;
  engine?: EngineSetting;
  resolution?: Resolution;
  renderer?: Renderer;
  multiProcess?: boolean;
  minidump?: boolean;
  language?: Language;
  gameLanguage?: GameLanguage;
  gameEncoding?: GameEncoding;
  profile: string;
  headed: boolean;
  headlessAudio?: boolean;
  timeout: number;
  shutdownTimeout?: number;
  requiredFiles?: RequiredFiles;
  textMap?: Record<string, string>;
  screenshots: Capture;
  timeMultiplier: number;
  debug?: { stopped: boolean };
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  onBusy?: (waiting: boolean) => void;
  onRetry?: () => void;
}

export type Launch = (options: LaunchOptions) => Promise<Session>;
