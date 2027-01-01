let lastFile: number | null = null,
  lastLine: number | null = null,
  lastStep: string | undefined;
function codeLine(text: string, index: number, fileIndex: number) {
  const number = index + 1;
  const row = el('div', '', 'line');
  const button = el('button', number);
  button.title = strings.breakpoint + ' ' + number;
  button.disabled = !!offline;
  button.onclick = () => send('toggle/' + number + '/' + fileIndex);
  row.append(button);
  if (!offline) {
    const spec = report.catalog.find((s) => s.fileIndex === fileIndex && s.line === number);
    if (spec) addTestActions(row, spec, true);
  }
  const tokens =
    /(\/\/.*|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`|\b(?:import|from|const|let|if|return|function|await|async|export|type|true|false|new|throw|test|beforeAll|beforeEach|afterAll|afterEach)\b)/g;
  const code = el('span');
  text.split(tokens).forEach((part, i) => {
    if (i % 2 === 0) code.append(document.createTextNode(part));
    else
      code.append(
        el(
          'span',
          part,
          part.startsWith('//') ? 'comment' : /^['"`]/.test(part) ? 'string' : 'keyword',
        ),
      );
  });
  row.append(code);
  return row;
}
function source(fileIndex: number, line: number | null) {
  const file = report.files[fileIndex]!;
  const view = get('source');
  if (fileIndex !== lastFile) {
    get('file').textContent = file.file;
    view.replaceChildren(...file.source.map((text, i) => codeLine(text, i, fileIndex)));
    lastFile = fileIndex;
    lastLine = null;
  }
  for (const [i, row] of Array.from(view.children).entries()) {
    row.classList.toggle('active', i + 1 === line);
    const enabled = file.breakpoints.includes(i + 1);
    for (const action of row.querySelectorAll<HTMLButtonElement>('.inlineRun'))
      action.disabled = busy();
    row.firstElementChild!.classList.toggle('point', enabled);
    row.firstElementChild!.setAttribute('aria-pressed', String(enabled));
  }
  get('points').hidden = !!offline || !file.breakpoints.length;
  get('points').textContent = strings.clear + ' (' + file.breakpoints.length + ')';
  get('points').onclick = () => send('clear/0/' + fileIndex);
  if (line && line !== lastLine) {
    const row = view.children[line - 1];
    if (row) {
      const offset = row.getBoundingClientRect().top - view.getBoundingClientRect().top;
      if (!lastLine || offset < 0 || offset > view.clientHeight - 32)
        view.scrollTop += offset - view.clientHeight * 0.3;
    }
  }
  lastLine = line;
}

/* exported details */
function details(spec: CatalogEntry, pinnedStep: number | null, test?: TestResult) {
  const steps = test?.steps ?? [];
  const step =
    steps.find((s) => s.id === pinnedStep) ??
    (report.done && test?.status === 'failed' ? steps.find((s) => s.status === 'failed') : null) ??
    steps.at(-1);
  source(spec.fileIndex, step?.line || spec.line);
  const list = get('steps');
  const top = list.scrollTop;
  list.replaceChildren();
  for (const entry of steps) {
    const row = el('button', '', 'row ' + entry.status + (entry === step ? ' selected' : ''));
    row.append(
      el('b', String(entry.id).padStart(2, '0')),
      icon(entry.status),
      el('span', entry.name),
      el(
        'small',
        entry.video
          ? entry.videoInfo?.video === false
            ? 'M4A'
            : 'MP4'
          : entry.skippedCapture
            ? strings.noPng
            : duration(entry.ms) || labels[entry.status],
      ),
    );
    row.title = labels[entry.status] + (entry.line ? ' · ' + strings.line + ' ' + entry.line : '');
    row.onclick = () => inspect(spec.id, entry.id);
    list.append(row);
  }
  list.scrollTop = pinnedStep ? top : list.scrollHeight;
  const selected = list.querySelector('.selected');
  if (!pinnedStep && selected && step !== steps.at(-1))
    list.scrollTop += selected.getBoundingClientRect().top - list.getBoundingClientRect().top;
  get('stepCount').textContent = String(steps.length);
  get('time').textContent = duration(test?.ms);
  const previous = step && steps[steps.indexOf(step) - 1];
  const snapshot = step?.state || step?.menu || step?.image ? step : previous;
  const state = snapshot?.state;
  const menu = snapshot?.menu;
  const zoom = get('zoom');
  const base = offline ? '' : 'runs/' + report.run + '/';
  const video = get('video');
  const audioOnly = step?.videoInfo?.video === false;
  get('mp4').textContent = audioOnly ? strings.downloadAudio : strings.downloadVideo;
  video.classList.toggle('audio-only', audioOnly);
  video.hidden = get('mp4').hidden = !step?.video;
  if (step?.video) {
    const url = base + step.video;
    if (video.getAttribute('src') !== url) get('mp4').href = video.src = url;
  } else if (video.hasAttribute('src')) {
    video.removeAttribute('src');
    video.load();
  }
  zoom.hidden = !snapshot?.image || !video.hidden;
  const diagnostic = step?.diagnosticImage;
  get('png').hidden = !diagnostic && (!snapshot?.image || video.hidden);
  get('png').textContent = diagnostic ? 'PNG (diagnostic)' : 'PNG';
  if (diagnostic) get('png').href = base + diagnostic;
  if (snapshot?.image) {
    const url = base + snapshot.image;
    if (!diagnostic) get('png').href = url;
    if (get('image').getAttribute('src') !== url) zoom.href = get('image').src = url;
  }
  get('empty').hidden = !zoom.hidden || !video.hidden;
  get('empty').textContent =
    state || menu
      ? strings.noShot
      : test?.status === 'stopped'
        ? strings.testStopped
        : test?.error
          ? strings.loadFailed
          : strings.awaitLoad;
  const clip = step?.videoInfo;
  get('frame').textContent = clip
    ? audioOnly
      ? `AAC · ${(clip.frames / clip.fps).toFixed(2)} s`
      : `${clip.width}×${clip.height} · ${clip.fps} fps${clip.audio ? ' · AAC' : ''}`
    : menu
      ? menu.label || menu.item || ''
      : state
        ? strings.frame + ' ' + state.frame + (snapshot !== step ? ' ' + strings.beforeStep : '')
        : '';
  get('world').textContent = menu?.name || state?.world || '';
  const shutdown = test?.shutdown;
  const phases = {
    'before-quit': strings.beforeQuit,
    'without-quit': strings.noQuit,
    'after-send': strings.afterSend,
    'after-ack': strings.afterAck,
  };
  const message = [
    step?.error || (step === steps.at(-1) && test?.error),
    step?.screenshotError,
    shutdown?.status === 'failed' &&
      [
        strings.shutdownFailed,
        shutdown.error,
        phases[shutdown.exitPhase] +
          (shutdown.afterAckMs === undefined ? '' : ' · ' + shutdown.afterAckMs + ' ms'),
        shutdown.quitError,
        shutdown.lastCommand !== shutdown.lastResponse?.command && shutdown.lastCommand,
        shutdown.lastResponse && shutdown.lastResponse.command + ' → ' + shutdown.lastResponse.json,
        shutdown.fault?.stackCandidates?.length &&
          strings.stackCandidates +
            ' · ' +
            shutdown.fault.stackCandidates
              .map((entry) =>
                entry.module && entry.offset ? entry.module + '+' + entry.offset : entry.address,
              )
              .join(' · '),
      ]
        .filter(Boolean)
        .join('\n'),
  ]
    .filter(Boolean)
    .join('\n');
  get('error').hidden = !message;
  get('error').textContent = message;
  const stats = get('stats');
  stats.replaceChildren();
  if (state) {
    const h = state.hero;
    for (const [key, val] of Object.entries({
      [strings.health]: h.hp + ' / ' + h.maxHp,
      [strings.mana]: h.mana + ' / ' + h.maxMana,
      [strings.level]: h.level,
      ...(report.gameEncoding &&
        report.gameEncoding !== 'auto' && {
          [strings.gameEncoding]: report.gameEncoding.replace('windows-', 'CP'),
        }),
      [strings.xp]: h.xp,
      [strings.lp]: h.lp,
      [strings.strength]: h.strength,
      ...(h.dexterity != null && { [strings.dexterity]: h.dexterity }),
      [strings.weaponSkill]: h.oneHanded + '%',
      [strings.time]:
        String(state.hour).padStart(2, '0') + ':' + String(state.minute).padStart(2, '0'),
      X: h.x.toFixed(1),
      Y: h.y.toFixed(1),
      Z: h.z.toFixed(1),
      [strings.dialog]: state.dialog ? strings.yes : strings.no,
      [strings.inventory]: state.inventoryOpen ? strings.open : strings.shut,
      ...(state.testMode != null && {
        [strings.testMode]: state.testMode ? strings.yes : strings.no,
      }),
      ...(state.consoleOpen != null && {
        [strings.consoleOpen]: state.consoleOpen ? strings.yes : strings.no,
      }),
      ...(state.numAlphaPolys != null && { [strings.alphaPolys]: state.numAlphaPolys }),
      ...(state.alphaLimitReached != null && {
        [strings.alphaLimitReached]: state.alphaLimitReached ? strings.yes : strings.no,
      }),
    })) {
      const pair = el('div');
      pair.append(el('dt', key), el('dd', val));
      stats.append(pair);
    }
  }
  get('value').textContent = [
    state?.dialogNpc && strings.talk + '  ' + state.dialogNpc,
    state?.hero.melee && strings.weapon + '  ' + state.hero.melee,
    state?.hero.armor && strings.armor + '  ' + state.hero.armor,
    ...(state?.choices || []),
    state?.focus && strings.target + '  ' + state.focus,
    ...(state?.hud || []),
    step?.value !== undefined && JSON.stringify(step.value, null, 2),
  ]
    .filter(Boolean)
    .join('\n');
  const key = [spec.id, step?.id].join('/');
  if (lastStep !== key) get('info').scrollTop = 0;
  lastStep = key;
}

if (offline) {
  document.body.classList.add('offline');
  get('product').textContent = strings.report;
  for (const id of ['sessionBar', 'settings', 'close', 'reload', 'selection'])
    get(id).hidden = true;
  receive(offline);
} else {
  setInterval(clock, 500);
  poll();
}
