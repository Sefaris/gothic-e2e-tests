/* eslint @typescript-eslint/consistent-type-imports: ["error", { "disallowTypeAnnotations": false }] -- These ambient declarations share a classic script scope. */
declare const strings: import('../i18n/en.ts').Messages;
// The report is one inline script, including when opened from file://.
type RunReport = import('../execution/report.ts').Report;
type CatalogEntry = import('../execution/report.ts').CatalogEntry;
type TestResult = import('../execution/report.ts').TestResult;
type RunMode = import('../execution/report.ts').Mode;
type SettingsResponse = Awaited<
  ReturnType<typeof import('../project/settings.ts').describeSettings>
>;
type BridgeResult = Awaited<ReturnType<typeof import('../project/bridge.ts').installBridge>>;
type GameOptions = Awaited<ReturnType<typeof import('../project/settings.ts').gameOptions>>;
declare const offline: RunReport | null;
type LiveSession = import('../live/ipc.ts').LiveInfo;
type LiveSnapshot = import('../live/control.ts').LiveControl['state'];

interface Window {
  gothicDesktop?: boolean;
  ipc?: { postMessage(message: string): void };
}

interface PanelElements {
  liveBox: HTMLDialogElement;
  liveSession: HTMLSelectElement;
  liveName: HTMLInputElement;
  liveNew: HTMLInputElement;
  liveSync: HTMLInputElement;
  liveAssisted: HTMLInputElement;
  liveCommand: HTMLInputElement;
  liveForm: HTMLFormElement;
  liveLaunch: HTMLButtonElement;
  liveQuit: HTMLButtonElement;
  liveSend: HTMLButtonElement;
  mode: HTMLSelectElement;
  shots: HTMLSelectElement;
  search: HTMLInputElement;
  skip: HTMLInputElement;
  report: HTMLAnchorElement;
  zoom: HTMLAnchorElement;
  image: HTMLImageElement;
  video: HTMLVideoElement;
  mp4: HTMLAnchorElement;
  png: HTMLAnchorElement;
  settingsBox: HTMLDialogElement;
  settingsForm: HTMLFormElement;
}

type ButtonId =
  'live' | 'settings' | 'start' | 'debug' | 'retry' | 'reload' | 'next' | 'close' | 'saveSettings';
