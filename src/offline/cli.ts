import { parseArgs } from 'node:util';
import { inspectOfflineAsset, setupZenKit } from './index.ts';
import type { OfflineOptions } from './index.ts';

export async function runOfflineCli(args: string[]): Promise<void> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        python: { type: 'string' },
        'zenkit-dir': { type: 'string' },
        engine: { type: 'string' },
        'require-vob': { type: 'string', multiple: true },
        'require-waypoint': { type: 'string', multiple: true },
        route: { type: 'string', multiple: true },
        'require-symbol': { type: 'string', multiple: true },
        'require-bone': { type: 'string', multiple: true },
        'require-file': { type: 'string', multiple: true },
        'min-frames': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    if (values.help || !positionals.length) {
      console.log(
        'gothic-test offline setup [--python EXE] [--zenkit-dir DIR]\n' +
          'gothic-test offline inspect FILE [--engine auto|g1|g2] [--require-vob NAME] [--require-waypoint NAME] ' +
          '[--route FROM:TO] [--require-symbol NAME] [--require-bone NAME] [--require-file PATH] [--min-frames N]',
      );
      return;
    }
    const engine = values.engine ?? 'auto';
    if (engine !== 'auto' && engine !== 'g1' && engine !== 'g2')
      throw new Error('Expected engine auto, g1 or g2');
    const routes: [string, string][] = (values.route ?? []).map((route) => {
      const pair = route.split(':');
      if (pair.length !== 2 || !pair[0] || !pair[1]) throw new Error('Expected --route FROM:TO');
      return [pair[0], pair[1]];
    });
    const options: OfflineOptions = {
      engine,
      routes,
      vobs: values['require-vob'] ?? [],
      waypoints: values['require-waypoint'] ?? [],
      symbols: values['require-symbol'] ?? [],
      bones: values['require-bone'] ?? [],
      files: values['require-file'] ?? [],
      ...(values.python ? { python: values.python } : {}),
      ...(values['zenkit-dir'] ? { zenkitDir: values['zenkit-dir'] } : {}),
      ...(values['min-frames'] !== undefined ? { minFrames: Number(values['min-frames']) } : {}),
    };
    if (positionals[0] === 'setup' && positionals.length === 1) {
      console.log(
        JSON.stringify({
          backend: 'zenkit-static',
          status: 'PASS',
          cache: await setupZenKit(options),
        }),
      );
      return;
    }
    if (positionals[0] !== 'inspect' || positionals.length !== 2 || !positionals[1]) {
      throw new Error('Expected offline setup or offline inspect FILE');
    }
    const report = await inspectOfflineAsset(positionals[1], options);
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'PASS') process.exitCode = report.status === 'UNSUPPORTED' ? 2 : 1;
  } catch (error) {
    console.error(
      JSON.stringify({
        backend: 'zenkit-static',
        status: 'FAIL',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exitCode = 1;
  }
}
