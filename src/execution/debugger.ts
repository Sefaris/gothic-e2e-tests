import type { Report, StepResult } from './report.ts';

type DebugReport = Pick<Report, 'headed' | 'source' | 'tests'> &
  Partial<Pick<Report, 'files'>> & {
    breakpoints?: number[];
  };

export class Debugger {
  readonly report: DebugReport;
  private single: boolean;
  private debug: boolean;
  private resume: (() => void) | null = null;
  stopped = false;
  takeover = false;

  constructor(report: DebugReport, debug = true) {
    this.report = report;
    this.single = this.debug = debug;
    report.breakpoints ??= [];
  }
  control(action: string, line = 0, fileIndex = 0) {
    if (action === 'toggle') {
      const file = this.report.files ? this.report.files[fileIndex] : this.report;
      if (!file || !Number.isInteger(line) || line < 1 || line > file.source.length) return false;
      const points = (file.breakpoints ??= []);
      if (points.includes(line)) points.splice(points.indexOf(line), 1);
      else points.push(line);
    } else if (action === 'pause') {
      this.debug = true;
      this.single = true;
    } else if (
      action === 'takeover' &&
      this.resume &&
      this.report.headed &&
      this.report.tests.at(-1)?.steps.some((step) => step.state)
    ) {
      this.takeover = this.stopped = true;
      this.resume();
      this.resume = null;
    } else if (action === 'stop') {
      this.stopped = true;
      this.resume?.();
      this.resume = null;
    } else if (this.resume && (action === 'next' || action === 'run')) {
      this.single = action === 'next';
      this.resume();
      this.resume = null;
    } else return false;
    return true;
  }
  async before(step: StepResult, pause = false, fileIndex = 0) {
    const points = this.report.files?.[fileIndex]?.breakpoints ?? this.report.breakpoints;
    if (
      !this.stopped &&
      (this.single ||
        (this.debug && (pause || (step.line !== null && points?.includes(step.line)))))
    ) {
      step.status = 'paused';
      await new Promise<void>((resolve) => {
        this.resume = resolve;
      });
    }
    if (this.stopped) throw Error('Stopped by user');
  }
}
