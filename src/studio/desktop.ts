import { messages } from '../i18n/index.ts';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Studio } from './controller.ts';

interface Panel {
  url: string;
  close: () => void;
  onClose: (callback: () => void) => void;
}

// The CLI owns both the server and its desktop client. Closing the window
// cancels any in-flight run through the same cleanup path as Studio's Stop.
export function openStudio(studio: Studio, panel: Panel, browser: boolean) {
  const windows = process.platform === 'win32';
  const openBrowser = () => {
    const client = windows
      ? spawn(
          join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'),
          ['url.dll,FileProtocolHandler', panel.url],
          { windowsHide: true, stdio: 'ignore' },
        )
      : spawn('xdg-open', [panel.url], { stdio: 'ignore' });
    client.on('error', () =>
      console.warn(messages(studio.options.language).cliFallback + ' ' + panel.url),
    );
    client.unref();
  };
  const host =
    process.env.GOTHIC_TEST_STUDIO || join(import.meta.dirname, '../GothicTestStudio.exe');
  if (!windows || browser || !existsSync(host)) return openBrowser();

  const client = spawn(host, [panel.url], { stdio: 'ignore' });
  let closing = false;
  function closeClient() {
    closing = true;
    if (client.exitCode === null) client.kill();
  }
  process.once('exit', closeClient);
  panel.onClose(closeClient);
  client.once('error', (error) => console.warn('Studio: ' + error.message));
  client.once('close', (code) => {
    process.off('exit', closeClient);
    if (closing) return;
    if (code !== 0) {
      console.warn(messages(studio.options.language).cliFallback);
      return openBrowser();
    }
    if (studio.live) studio.live.abort.abort();
    else if (studio.active) studio.debug.control('stop');
    panel.close();
  });
}
