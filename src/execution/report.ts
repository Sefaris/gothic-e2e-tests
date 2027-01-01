import type { Resolution } from '../project/resolution.ts';
import type { Engine } from '../project/engine.ts';
import type { GameEncoding, GameLanguage, Language } from '../i18n/index.ts';
import type { GameState, MenuState } from '../api/types.ts';
import type { Capture, Renderer } from '../project/settings.ts';
import type { Shutdown } from '../transport/shutdown.ts';

export type Mode = 'run' | 'debug' | 'play';

export interface StepResult {
  id: number;
  name: string;
  line: number | null;
  status: 'running' | 'paused' | 'passed' | 'failed' | 'stopped';
  ms?: number;
  state?: GameState | undefined;
  menu?: MenuState;
  value?: unknown;
  image?: string;
  diagnosticImage?: string;
  captureAssessment?: 'problematic-ddraw-world' | 'unknown-ddraw';
  video?: string;
  videoInfo?: {
    width: number;
    height: number;
    frames: number;
    fps: number;
    audio?: boolean;
    video?: boolean;
  };
  skippedCapture?: boolean;
  screenshotError?: string;
  error?: string;
}

export interface TestResult {
  id?: number;
  name: string;
  fileIndex: number;
  status: 'starting' | 'waiting' | 'running' | 'passed' | 'failed' | 'shutdownFailed' | 'stopped';
  shutdown?: Shutdown;
  steps: StepResult[];
  starts: number;
  error?: string;
  busy?: boolean;
  reused?: boolean;
  forced?: boolean;
  simulatedKills?: number;
  simulatedHits?: number;
  ms?: number;
}

export interface CatalogEntry {
  title: string;
  groups: string[];
  id: number;
  fileIndex: number;
  name: string;
  line: number | null;
}

export interface Report {
  engine: Engine;
  resolution: Resolution;
  renderer: Renderer;
  multiProcess: boolean;
  language: Language;
  gameLanguage: GameLanguage;
  gameEncoding: GameEncoding;
  file: string;
  source: string[];
  files: { file: string; source: string[]; breakpoints: number[] }[];
  catalog: CatalogEntry[];
  profile: string;
  headed: boolean;
  headlessAudio: boolean;
  slot: number;
  skipDialogs: boolean;
  timeMultiplier: number;
  reuseGame: boolean;
  handedOff: boolean;
  selected: number[];
  total: number;
  mode: Mode | 'idle';
  screenshots: Capture;
  run: number;
  started: string;
  finished: string;
  done: boolean;
  stopped: boolean;
  passed: boolean;
  error: string;
  tests: TestResult[];
}
