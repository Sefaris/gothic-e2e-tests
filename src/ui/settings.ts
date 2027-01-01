function setupTitlebar() {
  if (!window.gothicDesktop || !window.ipc || offline) return;
  const ipc = window.ipc;
  const post = (message: string) => ipc.postMessage(message);
  get('system').hidden = false;
  get('close').hidden = true;
  get('minimize').onclick = () => post('minimize');
  get('maximize').onclick = () => post('maximize');
  get('exit').onclick = () => post('close');
  const bar = get('titlebar');
  bar.onmousedown = (e) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('button'))) return;
    if (e.detail === 2) post('maximize');
    else post('drag');
  };
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const handle = el('div', '', 'edge ' + dir);
    handle.style.cursor = dir + '-resize';
    handle.onmousedown = (e) => {
      if (!e.button) post(dir);
    };
    document.body.append(handle);
  }
}

async function postJson(
  route: 'options',
  body: { game: string; profile: string; engine: string },
): Promise<GameOptions>;
async function postJson(
  route: 'bridge',
  body: { game: string; profile: string; engine: string },
): Promise<BridgeResult>;
async function postJson(route: 'pick', body: { initial: string }): Promise<string | null>;
async function postJson(route: 'live', body: unknown): Promise<unknown>;
async function postJson(route: string, body: unknown): Promise<unknown> {
  const res = await fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error(await res.text());
  return res.json();
}

function setupSettings() {
  const box = get('settingsBox');
  const form = get('settingsForm');
  box.oncancel = (e) => {
    if (form.inert) e.preventDefault();
  };
  let requiredFiles: Record<string, readonly string[]> = {};
  let textMap: Record<string, string> = {};
  function field(
    name:
      | 'skipDialogs'
      | 'headlessAudio'
      | 'reuseGame'
      | 'multiProcess'
      | 'seconds'
      | 'shutdownSeconds',
  ): HTMLInputElement;
  function field(name: string): HTMLInputElement | HTMLSelectElement;
  function field(name: string) {
    const node = form.elements.namedItem(name);
    if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement))
      throw Error('Missing settings field ' + name);
    return node;
  }
  const showError = (message: string) => {
    get('settingsError').hidden = !message;
    get('settingsError').textContent = message;
  };
  let version = 0;
  let steam: SettingsResponse['steam'];
  let choice: 'g1' | 'g2';
  let gamePaths = new Map<string, string>();
  const steamSelect = field('steam');
  function suggest(engine: 'g1' | 'g2') {
    choice = engine;
    const { paths, installed } = steam[engine];
    const label = (path: string) =>
      installed.includes(path) ? strings.installed : strings.suggested;
    steamSelect.replaceChildren(
      new Option('Steam', ''),
      ...paths.map((path) => new Option(label(path) + ' · ' + path, path)),
    );
    steamSelect.title = paths.join('\n');
  }
  function showChecks(
    data: Pick<GameOptions, 'checks' | 'binary' | 'missing' | 'root'>,
    result?: BridgeResult,
  ) {
    const labels = {
      game: data.binary,
      union: 'Union',
      bridge: 'GothicTest.dll',
      profile: strings.profile,
      data: strings.gameFiles,
    };
    const panel = get('gameCheck');
    panel.replaceChildren(
      ...data.checks.map(({ key, files, ok }) => {
        const row = el('span', labels[key], 'checkItem' + (ok ? '' : ' failed'));
        row.title = files.join('\n');
        row.prepend(icon(ok ? 'passed' : 'failed'));
        return row;
      }),
    );
    if (data.checks.every((c) => (c.key !== 'game' && c.key !== 'union') || c.ok)) {
      const installed = data.checks.some((c) => c.key === 'bridge' && c.ok);
      const button = el(
        'button',
        installed ? strings.bridgeUpdate : strings.bridgeInstall,
        'installBridge',
      );
      button.type = 'button';
      button.title = data.root + '/System/Autorun/GothicTest.dll';
      button.onclick = async () => {
        if (form.inert) return;
        form.inert = true;
        button.textContent = strings.bridgeBusy;
        showError('');
        try {
          const result = await postJson('bridge', {
            game: data.root,
            profile: field('profile').value,
            engine: field('engine').value,
          });
          await scan(result);
        } catch (e) {
          showError(reason(e));
        } finally {
          form.inert = false;
          button.textContent = installed ? strings.bridgeUpdate : strings.bridgeInstall;
        }
      };
      const actions = el('div', '', 'bridgeActions');
      actions.append(button);
      if (result) actions.append(el('span', result.message, 'bridgeResult'));
      panel.append(actions);
      if (result?.backup) panel.append(el('div', strings.bridgeBackup + ' · ' + result.backup));
    }
    if (data.missing.length)
      panel.append(el('div', strings.missing + ' · ' + data.missing.join(', '), 'problem'));
    else if (data.root !== field('game').value) panel.append(el('div', data.root));
  }
  function slots(available: number[], selected: string | number) {
    field('slot').replaceChildren(
      ...Array.from({ length: 20 }, (_, i) => {
        const id = i + 1;
        return new Option(
          id + (available.includes(id) ? ' · ' + strings.saveExists : ''),
          String(id),
        );
      }),
    );
    field('slot').value = String(selected);
  }
  async function scan(result?: BridgeResult) {
    clearTimeout(scanTimer);
    const request = ++version;
    get('gameCheck').replaceChildren();
    const game = field('game').value.trim(),
      profile = field('profile').value;
    if (!game) {
      get('gameCheck').replaceChildren();
      return;
    }
    showError('');
    try {
      const data = await postJson('options', { game, profile, engine: field('engine').value });
      if (request !== version) return;
      if (field('engine').value === 'auto' && data.engine !== choice) suggest(data.engine);
      gamePaths.set(choice, game);
      const match = data.profiles.find((p) => p.toLowerCase() === profile.toLowerCase());
      const profiles = match ? data.profiles : [profile, ...data.profiles];
      field('profile').replaceChildren(...profiles.map((p) => new Option(p, p)));
      field('profile').value = match || profile;
      slots(data.slots, field('slot').value);
      showChecks(data, result);
    } catch (e) {
      if (request === version) showError(reason(e));
    }
  }
  for (const button of form.querySelectorAll<HTMLButtonElement>('[data-pick]'))
    button.onclick = async () => {
      const input = field(button.dataset.pick!);
      button.disabled = true;
      showError('');
      try {
        const path = await postJson('pick', { initial: input.value.trim() });
        if (path && box.open) {
          input.value = path;
          if (input === field('game')) await scan();
        }
      } catch (e) {
        showError(reason(e));
      } finally {
        button.disabled = false;
      }
    };
  get('settings').onclick = async () => {
    if (!report || busy()) return;
    try {
      const response = await fetch('settings');
      if (!response.ok) throw Error(strings.readError);
      const current: SettingsResponse = await response.json();
      const { file, values } = current;
      steam = current.steam;
      gamePaths = new Map();
      const fallback = steam.g2.installed.length || !steam.g1.installed.length ? 'g2' : 'g1';
      const firstRun = values.game === 'game' && current.checks.every((check) => !check.ok);
      suggest(firstRun && values.engine === 'auto' ? fallback : current.engine);
      for (const key of [
        'game',
        'out',
        'mode',
        'screenshots',
        'timeMultiplier',
        'language',
        'gameLanguage',
        'gameEncoding',
        'engine',
      ] as const)
        field(key).value = String(values[key]);
      if (firstRun) field('game').value = steam[choice].paths[0]!;
      const sizes = new Set([
        '640x480',
        '800x600',
        '1024x768',
        '1280x720',
        '1280x960',
        '1366x768',
        '1600x900',
        '1920x1080',
        '2560x1440',
        '3440x1440',
        '3840x2160',
        values.resolution,
      ]);
      field('resolution').replaceChildren(
        ...Array.from(
          sizes,
          (size) =>
            new Option(
              size.replace('x', ' × ') + (size === '640x480' ? ' (' + strings.default + ')' : ''),
              size,
            ),
        ),
      );
      field('resolution').value = values.resolution;
      field('profile').replaceChildren(new Option(values.profile, values.profile));
      slots([], values.slot);
      field('reuseGame').checked = values.reuseGame;
      field('renderer').value = values.renderer;
      field('multiProcess').checked = values.multiProcess;
      field('skipDialogs').checked = values.skipDialogs;
      field('headlessAudio').checked = values.headlessAudio;
      field('seconds').valueAsNumber = values.timeout / 1000;
      field('shutdownSeconds').valueAsNumber = values.shutdownTimeout / 1000;
      requiredFiles = values.requiredFiles ?? {};
      textMap = values.textMap;
      get('configPath').textContent = strings.config + '  ' + file;
      get('gameCheck').replaceChildren();
      showError('');
      box.showModal();
      await scan();
    } catch (e) {
      error(reason(e));
    }
  };
  steamSelect.onchange = () => {
    if (!steamSelect.value) return;
    field('game').value = steamSelect.value;
    steamSelect.value = '';
    void scan();
  };
  field('engine').onchange = () => {
    const selected = field('engine').value;
    if (selected === 'g1' || selected === 'g2') {
      gamePaths.set(choice, field('game').value.trim());
      suggest(selected);
      field('game').value = gamePaths.get(selected) || steam[selected].paths[0]!;
    }
    void scan();
  };
  field('profile').onchange = field('game').onchange = () => scan();
  let scanTimer: ReturnType<typeof setTimeout>;
  field('game').oninput = () => {
    ++version;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 350);
    get('gameCheck').textContent = strings.relative;
    get('gameCheck').classList.remove('failed');
  };
  get('discard').onclick = get('cancelSettings').onclick = () => box.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    get('saveSettings').disabled = true;
    try {
      const values = {
        resolution: field('resolution').value,
        engine: field('engine').value,
        language: field('language').value,
        gameLanguage: field('gameLanguage').value,
        gameEncoding: field('gameEncoding').value,
        game: field('game').value.trim(),
        profile: field('profile').value.trim(),
        slot: Number(field('slot').value),
        out: field('out').value.trim(),
        timeMultiplier: Number(field('timeMultiplier').value),
        reuseGame: field('reuseGame').checked,
        renderer: field('renderer').value,
        multiProcess: field('multiProcess').checked,
        timeout: Math.round(field('seconds').valueAsNumber * 1000),
        shutdownTimeout: Math.round(field('shutdownSeconds').valueAsNumber * 1000),
        requiredFiles,
        textMap,
        mode: field('mode').value,
        screenshots: field('screenshots').value,
        skipDialogs: field('skipDialogs').checked,
        headlessAudio: field('headlessAudio').checked,
      };
      const response = await fetch('settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      if (!response.ok) throw Error(await response.text());
      const saved: SettingsResponse = await response.json();
      if (saved.values.language !== document.documentElement.lang) {
        location.reload();
        return;
      }
      get('mode').value = values.mode;
      get('skip').checked = values.skipDialogs;
      customCapture = values.screenshots !== 'auto';
      if (customCapture) get('shots').value = values.screenshots;
      else get('mode').dispatchEvent(new Event('change'));
      displayProfile(profileLabel({ ...saved.values, engine: saved.engine }));
      box.close();
      lastRaw = null;
      refresh?.();
      error(
        saved.missing.length
          ? strings.saved + ' ' + strings.missing + '  ' + saved.missing.join(', ')
          : '',
      );
    } catch (e) {
      showError(reason(e));
    } finally {
      get('saveSettings').disabled = false;
    }
  };
}
if (!offline) {
  setupTitlebar();
  setupSettings();
}
