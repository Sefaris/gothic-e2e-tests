function setupLive() {
  const box = get('liveBox'),
    select = get('liveSession'),
    launch = get('liveLaunch');
  const result = get('liveResult'),
    error = get('liveError'),
    state = get('liveState');
  let sessions: LiveSession[] = [];
  let starting: string | undefined;
  let polling = false;
  let timer: number | undefined;
  let pending = false;
  let previous = '';
  const selected = () => sessions.find((s) => s.id === select.value);
  const send = (session: LiveSession, command: string) =>
    postJson('live', { action: 'send', name: session.name, id: session.id, command });

  function updateButtons() {
    const blocked = !selected() || pending;
    get('liveSend').disabled = blocked;
    for (const button of get('liveShortcuts').querySelectorAll('button')) button.disabled = blocked;
  }
  async function refresh() {
    if (!box.open || polling) return;
    polling = true;
    try {
      const response = await fetch('live');
      if (!response.ok) throw Error(await response.text());
      const status: {
        sessions: LiveSession[];
        owner?: string;
        starting: boolean;
        busy: boolean;
        error?: string;
      } = await response.json();
      const last = select.value;
      sessions = status.sessions;
      if (sessions.map((s) => s.id).join() !== previous || !select.options.length) {
        previous = sessions.map((s) => s.id).join();
        select.replaceChildren(
          new Option(strings.liveSession, ''),
          ...sessions.map(
            (s) =>
              new Option(
                s.name +
                  ' · PID ' +
                  s.pid +
                  ' · ' +
                  s.profile +
                  ' · ' +
                  (s.headed ? strings.window : strings.headless),
                s.id,
              ),
          ),
        );
        select.value =
          sessions.find((s) => s.id === last)?.id ??
          sessions.find((s) => s.name === status.owner)?.id ??
          '';
        if (last !== select.value) result.hidden = true;
      }
      starting = status.starting ? status.owner : undefined;
      launch.disabled = status.busy && !starting;
      launch.textContent = starting ? strings.cancel + ' · ' + starting : strings.liveLaunch;
      updateButtons();
      if (status.error) error.textContent = status.error;
      const active = selected();
      if (!active) {
        state.textContent = starting ? strings.starting + '…' : '';
        return;
      }
      const snapshot = (await send(active, 'get_state')) as LiveSnapshot;
      if (select.value !== active.id) return;
      const { world, frame, hero, moving, action, following, controlError, progress } = snapshot;
      const task = progress && progress.status !== 'idle' ? progress : undefined;
      state.textContent = [
        world,
        '#' + frame,
        'HP ' + hero.hp + '/' + hero.maxHp,
        'XYZ ' + [hero.x, hero.y, hero.z].map(Math.round).join(' '),
        moving,
        action,
        following && '→ ' + following,
        task?.waypoint && '→ ' + task.waypoint,
        task?.remaining != null &&
          task.status === 'running' &&
          Math.round(task.remaining / 100) + ' m',
        task && (task.status === 'running' ? task.command : task.status + ' · ' + task.reason),
        controlError,
      ]
        .filter(Boolean)
        .join(' · ');
    } catch (e) {
      state.textContent = reason(e);
    } finally {
      polling = false;
    }
  }
  async function execute(command: string) {
    const target = selected();
    if (!target || !command || pending) return;
    if (
      command === 'quit' &&
      !window.confirm(strings.liveEnding + ' ' + target.name + ' · PID ' + target.pid)
    )
      return;
    pending = true;
    updateButtons();
    error.textContent = '';
    result.hidden = true;
    try {
      const reply = await send(target, command);
      if (select.value !== target.id) return;
      result.textContent = JSON.stringify(reply, null, 2);
      result.hidden = false;
      result.scrollTop = 0;
    } catch (e) {
      error.textContent = reason(e);
    } finally {
      pending = false;
      updateButtons();
      void refresh();
    }
  }
  get('live').hidden = false;
  get('openLive').onclick = () => get('live').click();
  get('live').onclick = () => {
    get('liveProfile').textContent = [
      report?.profile,
      strings.slot + ' ' + report?.slot,
      get('mode').selectedOptions[0]?.textContent,
      '1×',
    ].join(' · ');
    box.showModal();
    void refresh();
    timer = window.setInterval(refresh, 500);
  };
  get('liveClose').onclick = () => box.close();
  box.onclose = () => window.clearInterval(timer);
  select.onchange = () => {
    result.hidden = true;
    state.textContent = error.textContent = '';
    updateButtons();
    void refresh();
  };
  get('liveRefresh').onclick = () => void refresh();
  get('liveAssisted').onchange = () => {
    get('liveSync').disabled = !get('liveAssisted').checked;
  };
  launch.onclick = async () => {
    launch.disabled = true;
    error.textContent = '';
    try {
      await postJson(
        'live',
        starting
          ? { action: 'cancel', name: starting }
          : {
              action: 'start',
              name: get('liveName').value.trim(),
              assisted: get('liveAssisted').checked,
              sync: get('liveAssisted').checked ? get('liveSync').value : '',
              newGame: get('liveNew').checked,
              headed: get('mode').value === 'window',
            },
      );
      if (!starting) {
        select.value = '';
        result.hidden = true;
      }
    } catch (e) {
      error.textContent = reason(e);
    } finally {
      void refresh();
    }
  };
  get('liveForm').onsubmit = (e) => {
    e.preventDefault();
    void execute(get('liveCommand').value.trim());
  };
  for (const button of get('liveShortcuts').querySelectorAll('button[data-command]'))
    button.addEventListener('click', () => void execute(button.getAttribute('data-command') ?? ''));
  get('liveQuit').onclick = () => void execute('quit');
}
if (!offline) setupLive();
