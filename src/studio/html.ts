import { readFile } from 'node:fs/promises';
import { messages, type Language } from '../i18n/index.ts';
import type { Report } from '../execution/report.ts';

function asset(name: string): Promise<string> {
  return readFile(new URL('../ui/' + name, import.meta.url), 'utf8');
}

// Node runs the checkout directly. Published packages contain precompiled
// scripts. Both variants produce a portable, self-contained offline report.
export async function browserScript(
  name: 'panel' | 'settings' | 'live' | 'detail',
): Promise<string> {
  if (import.meta.url.endsWith('.js')) return asset(name + '.js');
  const source = await asset(name + '.ts');
  const compiler = await import('typescript');
  return compiler.transpileModule(source, {
    compilerOptions: { target: compiler.ScriptTarget.ES2023, module: compiler.ModuleKind.None },
  }).outputText;
}

async function assets() {
  const [template, style, panel, settings, live, detail] = await Promise.all([
    asset('index.html'),
    asset('style.css'),
    browserScript('panel'),
    browserScript('settings'),
    browserScript('live'),
    browserScript('detail'),
  ]);
  return { template, style, code: [panel, settings, live, detail].join('\n') };
}

let cached: ReturnType<typeof assets> | undefined;
export async function html(
  data?: Report,
  language: Language = data?.language ?? 'en',
): Promise<string> {
  const { template, style, code } = await (cached ??= assets());
  const embedded = JSON.stringify(data ?? null).replaceAll('<', '\\u003c');
  const dictionary = messages(language);
  const fields: Record<string, string> = { ...dictionary, languageCode: language };
  const page = template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = fields[key];
    if (!value) throw Error('Unknown template message ' + key);
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  });
  const labels = JSON.stringify(dictionary).replaceAll('<', '\\u003c');
  return page
    .replace('/*style*/', () => style)
    .replace(
      '/*script*/',
      () => 'const strings = ' + labels + ';\nconst offline = ' + embedded + ';\n' + code,
    );
}
