function get<K extends keyof PanelElements>(id: K): PanelElements[K];
function get(id: ButtonId): HTMLButtonElement;
function get(id: string): HTMLElement;
function get(id: string) {
  const node = document.getElementById(id);
  if (!node) throw Error('Missing Studio element ' + id);
  return node;
}

function reason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

const labels = {
  idle: strings.idle,
  waiting: strings.waiting,
  starting: strings.starting,
  running: strings.running,
  passed: strings.passed,
  failed: strings.failed,
  shutdownFailed: strings.shutdownFailed,
  paused: strings.paused,
  stopped: strings.stopped,
  queued: strings.queued,
  skipped: strings.skipped,
};
const paths: Record<string, string> = {
  folder: 'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20',
  gamepad: 'M8 5h8q4 0 5 5l1 7q-1 5-6-1H8q-5 6-6 1l1-7q1-5 5-5zM6 11h4m-2-2v4m7-1h.1m2-2h.1',
  play: 'M6 4l13 8-13 8z',
  stop: 'M5 5h14v14H5z',
  pause: 'M8 5v14M16 5v14',
  next: 'M3 12h13m-6-6 6 6-6 6m10-14v16',
  focus: 'M4 9V4h5m6 0h5v5M4 15v5h5m11-5v5h-5M9 12h6m-3-3v6',
  bug: 'M9 7h6l2 3v6a5 5 0 0 1-10 0v-6zM9 7a3 3 0 0 1 6 0M5 4l3 4m11-4-3 4M3 10h4m10 0h4M3 15h4m10 0h4M4 21l4-3m8 0 4 3m-8-7v6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  reload: 'M20 5v6h-6m6 0a8 8 0 1 0-1 6',
  power: 'M12 2v10M6 5a9 9 0 1 0 12 0',
  camera: 'M3 7h5l2-3h4l2 3h5v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  passed: 'M4 12l5 5L20 6',
  failed: 'M5 5l14 14m0-14L5 19',
  idle: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  running: 'M19 16a8 8 0 1 1-4-11',
  queued: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 7v5l3 2',
  skipped: 'M5 12h14',
};
function icon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  const keys: Record<string, string> = {
    paused: 'pause',
    shutdownFailed: 'failed',
    stopped: 'stop',
    starting: 'running',
    waiting: 'queued',
  };
  path.setAttribute('d', paths[keys[name] || name] || paths.idle!);
  svg.append(path);
  return svg;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text: string | number = '', cls = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = String(text);
  return node;
}
function buttonText(node: HTMLElement, kind: string, text: string) {
  node.replaceChildren(icon(kind), document.createTextNode(text));
}
function duration(ms?: number) {
  if (ms == null) return '';
  if (ms < 1000) return Math.round(ms) + ' ms';
  const seconds = ms / 1000;
  return seconds < 60
    ? seconds.toFixed(1) + ' s'
    : Math.floor(seconds / 60) + ' min ' + Math.floor(seconds % 60) + ' s';
}
for (const node of document.querySelectorAll<HTMLElement>('[data-icon]'))
  node.prepend(icon(node.dataset.icon!));
let report: RunReport;
let closedStudio = false,
  sending = false,
  follow = true,
  reloading = false;
let focusId: number | undefined,
  pinnedStep: number | null = null;
let lastRaw: string | null = null,
  refresh: (() => void) | null = null;
let projectProfile: string | undefined;
function displayProfile(label: string) {
  projectProfile = label;
  get('profile').textContent = label;
}
let savedPlayback: { shots: string; mode: string; skip: boolean } | null = null;
const selection = new Set<number>();
function selectCase(id: number, selected: boolean) {
  if (selected) selection.add(id);
  else selection.delete(id);
}
const busy = () => !!report && report.mode !== 'idle' && !report.done;
const findTest = (id: number) => report.tests.find((t) => t.id === id);
const visible = () => {
  const query = get('search').value.toLowerCase().trim();
  return report.catalog.filter((s) =>
    (report.files[s.fileIndex]!.file + ' ' + s.name).toLowerCase().includes(query),
  );
};
function statusOf(spec: CatalogEntry, result?: TestResult): keyof typeof labels {
  if (result?.steps.at(-1)?.status === 'paused') return 'paused';
  if (result) return result.status;
  return report.selected.includes(spec.id) ? (report.done ? 'skipped' : 'queued') : 'idle';
}
function error(text: string) {
  get('alert').hidden = !text;
  get('alert').textContent = text;
}
async function send(route: string, data?: unknown) {
  if (offline || closedStudio || sending) return;
  sending = true;
  error('');
  try {
    const res = await fetch(route, { method: 'POST', body: data ? JSON.stringify(data) : null });
    if (!res.ok) throw Error((await res.text()) || strings.operationFailed);
    if (route === 'close') {
      closedStudio = true;
      get('status').textContent = strings.closed;
      document
        .querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
          'button,input,select',
        )
        .forEach((n) => (n.disabled = true));
    } else {
      if (route === 'reload') {
        reloading = true;
        get('search').value = '';
      }
      lastRaw = null;
      refresh?.();
    }
  } catch (e) {
    error(reason(e));
  } finally {
    sending = false;
  }
}
function start(
  mode: RunMode,
  ids = visible()
    .filter((s) => selection.has(s.id))
    .map((s) => s.id),
) {
  if (busy() || !ids.length) return;
  follow = true;
  pinnedStep = null;
  send('start', {
    ids,
    mode,
    screenshots: get('shots').value,
    headed: get('mode').value === 'window',
    skipDialogs: get('skip').checked,
  });
}
function inspect(id: number, step: number | null = null) {
  focusId = id;
  follow = false;
  pinnedStep = step;
  draw();
}
get('start').onclick = () => start('run');
let customCapture = false;
get('shots').onchange = () => {
  customCapture = true;
};
get('skip').onchange = () => {
  if (busy()) send('skip-dialogs/' + Number(get('skip').checked));
};
get('mode').onchange = () => {
  if (!customCapture) get('shots').value = get('mode').value === 'window' ? 'manual' : 'all';
};
get('debug').onclick = () => start('debug');
get('retry').onclick = () =>
  start(
    'run',
    report.tests
      .filter((t) => t.id !== undefined && (t.status === 'failed' || t.status === 'shutdownFailed'))
      .map((t) => t.id!),
  );
get('search').oninput = () => renderCatalog();
get('latest').onclick = () => {
  follow = true;
  pinnedStep = null;
  draw();
};
for (const id of ['next', 'pause', 'run', 'stop', 'takeover', 'close', 'reload'])
  get(id).onclick = () => {
    follow = true;
    pinnedStep = null;
    send(id);
  };
document.onkeydown = (event) => {
  if (
    offline ||
    closedStudio ||
    !report ||
    document.querySelector('dialog[open]') ||
    event.repeat ||
    !['F8', 'F10'].includes(event.key)
  )
    return;
  event.preventDefault();
  const id = busy()
    ? event.key === 'F10'
      ? 'next'
      : 'run'
    : event.key === 'F10'
      ? 'debug'
      : 'start';
  if (!get(id).hidden) get(id).click();
};

const testActions = [
  ['run', 'play', strings.runTest],
  ['debug', 'bug', strings.debug],
  ['play', 'gamepad', strings.play],
] as const;
function addTestActions(row: HTMLElement, spec: CatalogEntry, inline = false) {
  for (const [mode, kind, title] of testActions) {
    const action = el('button', '', (inline ? 'inlineRun ' : 'tiny ') + mode);
    action.title = title + ' · ' + spec.name;
    if (!inline) action.dataset.key = mode + spec.id;
    action.setAttribute(
      'aria-label',
      action.title + (inline ? ' · ' + strings.line + ' ' + spec.line : ''),
    );
    action.append(icon(kind));
    action.disabled = busy();
    action.onclick = () => start(mode, [spec.id]);
    row.append(action);
  }
}

function renderCatalog() {
  const list = get('catalog');
  const shown = visible();
  const ids = shown.filter((s) => selection.has(s.id));
  const top = list.scrollTop;
  const previous =
    document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
  list.replaceChildren();
  const total = report.catalog.length;
  get('count').textContent = shown.length + (shown.length === total ? '' : ' / ' + total);
  buttonText(
    get('start'),
    'play',
    ids.length === total ? strings.all : strings.run + ' (' + ids.length + ')',
  );
  get('debug').disabled = get('start').disabled = busy() || !ids.length;
  if (!shown.length) list.append(el('div', strings.none, 'notice'));
  for (const [fileIndex, file] of report.files.entries()) {
    const specs = shown.filter((s) => s.fileIndex === fileIndex);
    if (!specs.length) continue;
    const group = el('div', '', 'group');
    if (!offline) {
      const check = el('input');
      check.type = 'checkbox';
      check.dataset.key = 'file' + fileIndex;
      check.setAttribute('aria-label', strings.selectFile + ' ' + file.file);
      check.checked = specs.every((s) => selection.has(s.id));
      check.indeterminate = !check.checked && specs.some((s) => selection.has(s.id));
      check.onchange = () => {
        for (const s of specs) selectCase(s.id, check.checked);
        renderCatalog();
      };
      group.append(check);
    }
    group.append(el('span', file.file), el('small', specs.length));
    list.append(group);
    let previousGroups: string[] = [];
    for (const spec of specs) {
      let shared = 0;
      while (shared < spec.groups.length && previousGroups[shared] === spec.groups[shared])
        ++shared;
      for (let depth = shared; depth < spec.groups.length; ++depth) {
        const members = specs.filter((test) =>
          spec.groups.slice(0, depth + 1).every((name, i) => test.groups[i] === name),
        );
        const header = el('div', '', 'group nested');
        header.style.paddingLeft = 18 + depth * 12 + 'px';
        if (!offline) {
          const check = el('input');
          check.type = 'checkbox';
          check.checked = members.every((s) => selection.has(s.id));
          check.indeterminate = !check.checked && members.some((s) => selection.has(s.id));
          check.setAttribute('aria-label', spec.groups[depth]!);
          check.onchange = () => {
            for (const member of members) selectCase(member.id, check.checked);
            renderCatalog();
          };
          header.append(check);
        }
        header.append(el('span', spec.groups[depth]), el('small', members.length));
        list.append(header);
      }
      previousGroups = spec.groups;
      const result = findTest(spec.id),
        status = statusOf(spec, result);
      const row = el('div', '', 'test' + (focusId === spec.id ? ' active' : ''));
      if (!offline) {
        const check = el('input');
        check.type = 'checkbox';
        check.dataset.key = 'check' + spec.id;
        check.checked = selection.has(spec.id);
        check.setAttribute('aria-label', strings.select + ' ' + spec.name);
        check.onchange = () => {
          selectCase(spec.id, check.checked);
          renderCatalog();
        };
        row.append(check);
      }
      const name = el('button', spec.title, 'name');
      name.dataset.key = 'name' + spec.id;
      const note = el(
        'small',
        labels[status] +
          (result?.ms == null ? '' : ' · ' + duration(result.ms)) +
          (result?.forced ? ' · ' + strings.forced : '') +
          (result?.simulatedKills ? ' · ' + strings.kills + ' ' + result.simulatedKills : '') +
          (result?.simulatedHits ? ' · ' + strings.hits + ' ' + result.simulatedHits : ''),
        status,
      );
      note.prepend(icon(status));
      name.append(note);
      name.onclick = () => inspect(spec.id);
      row.append(name);
      if (!offline) addTestActions(row, spec);
      list.append(row);
    }
  }
  list.scrollTop = top;
  if (previous)
    list
      .querySelector<HTMLElement>('[data-key="' + previous + '"]')
      ?.focus({ preventScroll: true });
}

function clock() {
  if (!report || !report.started) return;
  get('elapsed').textContent = duration(
    Math.max(
      0,
      (report.finished ? Date.parse(report.finished) : Date.now()) - Date.parse(report.started),
    ),
  );
}
function summary() {
  const tests = report.tests.filter((t) => t.id);
  const passed = tests.filter((t) => t.status === 'passed').length;
  const failed = tests.filter((t) => t.status === 'failed' || t.status === 'shutdownFailed').length;
  const hookErrors = report.tests.filter((t) => !t.id && t.status === 'failed');
  get('ok').textContent = String(passed);
  get('bad').textContent = String(failed + hookErrors.length);
  get('bad').classList.toggle('failed', !!(failed + hookErrors.length));
  get('rest').textContent = String((report.total || report.catalog.length) - passed - failed);
  get('pending').textContent = report.done ? strings.skipped : strings.pending;
  get('meter').replaceChildren(
    ...report.selected.map((id) => el('i', '', findTest(id)?.status || 'queued')),
  );
  get('elapsed').textContent = '';
  clock();
  get('reports').hidden = !!offline || !report.done || !!report.error;
  get('report').href = 'runs/' + report.run + '/report.html';
  get('retry').hidden = !failed;
  const errors = hookErrors.map((t) => t.name + ' · ' + t.error);
  if (report.error || errors.length) error([report.error, ...errors].filter(Boolean).join('\n'));
}

function profileLabel(
  settings: Pick<
    RunReport,
    'profile' | 'slot' | 'timeMultiplier' | 'engine' | 'resolution' | 'renderer' | 'multiProcess'
  >,
) {
  return (
    (settings.engine === 'g1' ? 'G1' : 'G2') +
    ' · ' +
    settings.profile +
    ' · ' +
    strings.slotShort +
    ' ' +
    settings.slot +
    ' · ' +
    settings.timeMultiplier +
    '× · ' +
    settings.resolution +
    (settings.renderer && settings.renderer !== 'auto'
      ? ' · ' + settings.renderer.toUpperCase()
      : '') +
    (settings.multiProcess ? ' · MultiProcess' : '')
  );
}
function draw() {
  if (!report.catalog.length) {
    get('profile').textContent = projectProfile || profileLabel(report);
    return;
  }
  const live = report.tests.at(-1);
  const paused = live?.steps.at(-1)?.status === 'paused';
  if (follow) focusId = live?.id ?? report.selected[0] ?? focusId;
  const spec = report.catalog.find((s) => s.id === focusId) ?? report.catalog[0]!;
  const test = findTest(spec.id);
  const current = report.handedOff
    ? strings.handedOff
    : report.done
      ? report.stopped
        ? strings.stopped
        : report.passed
          ? strings.success
          : strings.unsuccessful
      : paused
        ? strings.paused
        : labels[live?.status ?? 'starting'];
  const state = statusOf(spec, test);
  const status =
    report.mode === 'idle' ? spec.name : (follow ? current : labels[state]) + ' · ' + spec.name;
  buttonText(get('status'), report.mode === 'idle' ? 'play' : state, status);
  get('profile').textContent = projectProfile || profileLabel(report);
  document.body.classList.toggle('idle', !test?.steps.length);
  document.body.classList.toggle(
    'noShots',
    (report.screenshots === 'off' || (report.headed && !offline)) &&
      !test?.steps.some((s) => s.video),
  );
  get('controls').hidden = !busy() || !!offline;
  get('takeover').hidden = !paused || !report.headed || !live?.steps.some((s) => s.state);
  get('run').hidden = !paused;
  get('pause').hidden = paused;
  get('next').disabled = !paused;
  get('latest').hidden = follow || !busy();
  get('settings').disabled =
    get('mode').disabled =
    get('shots').disabled =
    get('close').disabled =
    get('reload').disabled =
      busy();
  renderCatalog();
  summary();
  details(spec, pinnedStep, test);
}

function receive(data: RunReport) {
  const init = !report || reloading;
  reloading = false;
  const preparing = data.mode === 'play';
  if (init || data.run !== report.run) {
    follow = true;
    pinnedStep = null;
    focusId = data.selected[0] ?? data.catalog[0]?.id ?? 0;
    if (!init && preparing)
      savedPlayback = {
        shots: get('shots').value,
        mode: get('mode').value,
        skip: get('skip').checked,
      };
    get('shots').value = data.screenshots;
    get('mode').value = data.headed ? 'window' : 'headless';
    get('skip').checked = data.skipDialogs;
    if (init) customCapture = data.screenshots !== (data.headed ? 'manual' : 'all');
  }
  if (init) {
    selection.clear();
    for (const s of data.catalog) selection.add(s.id);
    lastFile = null;
  }
  if (!init && report.run === data.run && report.skipDialogs !== data.skipDialogs)
    get('skip').checked = data.skipDialogs;
  if (data.done && preparing && savedPlayback) {
    get('shots').value = savedPlayback.shots;
    get('mode').value = savedPlayback.mode;
    get('skip').checked = savedPlayback.skip;
    savedPlayback = null;
  }
  report = data;
  draw();
  if (init && !offline && !data.catalog.length) {
    document.querySelector('main')!.hidden = true;
    get('liveOnly').hidden = false;
    get('live').click();
  }
}
/* exported displayProfile, poll */
async function poll() {
  while (!closedStudio) {
    try {
      const raw = await (await fetch('report')).text();
      if (!closedStudio && !sending && raw !== lastRaw) {
        receive(JSON.parse(raw));
        lastRaw = raw;
      }
    } catch (e) {
      if (!closedStudio) get('status').textContent = strings.disconnected + ' · ' + reason(e);
      lastRaw = null;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, report && !busy() && lastRaw ? 1500 : 240);
      refresh = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    refresh = null;
  }
}
