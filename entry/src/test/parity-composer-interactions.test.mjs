import test from 'node:test';
import assert from 'node:assert/strict';
import { composer, page, render, editor, input, key, enabled, tick } from './parity/composer-ui-fixture.mjs';
import { setup, readyTile, storageFixture } from './parity/composer-fixture.mjs';

async function inputSettings(f) {
  const settings = render('SettingsPage', { store: f.store, hosts: f.store.hosts });
  await settings.click('Input');
  return settings;
}

async function returnPreference(f, value) {
  const settings = await inputSettings(f);
  const label = settings.find('Send with Return');
  assert.ok(label, 'Input settings must expose the persisted Return-to-send preference');
  const toggle = settings.nodes().find(node => node.type === 'Toggle');
  assert.ok(toggle);
  toggle.attrs.onChange(value);
  settings.refresh();
  return settings;
}

for (const returnToSend of [false, true]) {
  for (const [name, modifiers, submits] of [['Return', [], returnToSend], ['Cmd+Return', ['Meta'], true],
    ['Shift+Return', ['Shift'], false], ['Option+Return', ['Alt'], false], ['Ctrl+Return', ['Ctrl'], false]]) {
    test(`C-I01 returnToSend=${returnToSend}, ${name}`, async t => {
      const f = composer(t);
      await returnPreference(f, returnToSend);
      const consumed = await key(f.ui, 2054, modifiers);
      assert.equal(f.calls.length, submits ? 1 : 0);
      if (submits) assert.equal(f.calls[0].method, 'sessions.prompt');
      else assert.equal(f.store.activeDraft.text, ' 你好 ');
      if (name === 'Ctrl+Return') assert.equal(consumed, false);
    });
  }
}

for (const state of ['plain', 'composing', 'pasting', 'insertingNewline']) {
  test(`C-I02 software Return while ${state}`, async t => {
    const f = composer(t);
    await returnPreference(f, true);
    const node = editor(f.ui);
    if (state === 'composing') node.attrs.onChange(' 你好 ', { offset: 4, value: 'ni' });
    if (state === 'pasting') node.attrs.onPaste('\n', { preventDefault() {} });
    if (state === 'insertingNewline') await key(f.ui, 2054, ['Shift']);
    const consumed = node.attrs.onWillInsert?.({ insertOffset: 4, insertValue: '\n' }) === false;
    if (!consumed) node.attrs.onChange(' 你好 \n', { offset: 4, value: state === 'composing' ? 'ni' : '' });
    await tick();
    assert.equal(consumed, state === 'plain');
    assert.equal(f.calls.length, state === 'plain' ? 1 : 0);
    assert.equal(f.store.activeDraft.text, state === 'plain' ? '' : ' 你好 \n');
  });
}

test('C-I03 Return is consumed even when submitting is disabled', async t => {
  const f = composer(t, { signal: 'offline' });
  await returnPreference(f, true);
  assert.equal(await key(f.ui, 2054), true);
  assert.deepEqual(f.methods(), []);
  assert.equal(f.store.activeDraft.text, ' 你好 ');
});

for (const mode of ['queue', 'steer']) for (const steering of [undefined, false, true]) {
  test(`C-I04 running mode=${mode}, steering=${steering} routes and survives settings reopen`, async t => {
    const f = composer(t, { status: 'running' });
    f.respond = request => request.method === 'agents.list'
      ? [{ id: 'codex', name: 'Codex', capabilities: steering === undefined ? {} : { steering } }]
      : request.method === 'sessions.queue' ? { itemId: 'q1' } : null;
    f.store.hostAgentsByHost[f.hostId] = await f.store.availableAgents(f.hostId);
    f.calls.length = 0;
    const settings = await inputSettings(f);
    await settings.click(mode === 'queue' ? 'Queue' : 'Send now');
    await f.ui.click('Queue');
    await tick();
    assert.deepEqual(f.methods(), mode === 'steer' && steering === true
      ? ['sessions.queue', 'sessions.steer'] : ['sessions.queue']);
    const reopened = await inputSettings(f);
    const selected = reopened.find(mode === 'queue' ? 'Queue' : 'Send now');
    assert.ok(selected);
    assert.ok(reopened.nodes().some(node => node.attrs.accessibilitySelected === true || node.attrs.checked === true),
      'Reopened settings retain the selected running-send mode');
  });
}

for (const outcome of ['accepted', 'missing itemId', 'steer failed']) {
  test(`${outcome === 'missing itemId' ? 'C-S05' : outcome === 'steer failed' ? 'C-S09' : 'C-S03'} steer ${outcome}`, async t => {
    const f = composer(t, { status: 'running' });
    f.respond = request => request.method === 'agents.list'
      ? [{ id: 'codex', name: 'Codex', capabilities: { steering: true } }] : null;
    f.store.hostAgentsByHost[f.hostId] = await f.store.availableAgents(f.hostId);
    f.calls.length = 0;
    const settings = await inputSettings(f);
    await settings.click('Send now');
    f.respond = request => {
      if (request.method === 'agents.list') return [{ id: 'codex', name: 'Codex', capabilities: { steering: true } }];
      return request.method === 'sessions.queue' && outcome !== 'missing itemId' ? { itemId: 'q1' } : {};
    };
    if (outcome === 'steer failed') f.fail = request => request.method === 'sessions.steer' ? Error('steer refused') : null;
    await f.ui.click('Queue');
    await tick();
    assert.deepEqual(f.methods(), outcome === 'missing itemId' ? ['sessions.queue'] : ['sessions.queue', 'sessions.steer']);
    assert.equal(f.store.activeDraft.text, '');
    if (outcome === 'steer failed') assert.equal(f.store.sessionIssue, 'send');
  });
}

for (const steering of [false, true]) {
  test(`C-S04 long-press Send now with host steering=${steering}`, async t => {
    const f = composer(t, { status: 'running' });
    f.respond = request => request.method === 'agents.list'
      ? [{ id: 'codex', name: 'Codex', capabilities: { steering } }]
      : request.method === 'sessions.queue' ? { itemId: 'q1' } : null;
    f.store.hostAgentsByHost[f.hostId] = await f.store.availableAgents(f.hostId);
    f.calls.length = 0;
    await f.ui.longPress('Queue');
    await f.ui.click('Send now');
    await tick();
    assert.deepEqual(f.methods(), ['sessions.queue', 'sessions.sendNow']);
    assert.deepEqual(f.calls[1].params, { sessionId: 's1', itemId: 'q1' });
    assert.equal(f.store.activeDraft.text, '');
  });
}

for (const kind of ['plain', 'blank', 'attachment', 'from', 'kettu', 'approval']) {
  test(`C-H01 input history filters ${kind} user messages and preserves original text`, async t => {
    const entry = { id: 'candidate', kind: 'user', content: [{ type: 'text', text: kind === 'blank' ? '  ' : '  历史稿  ' }] };
    if (kind === 'attachment') entry.content = [{ type: 'ref', ref: { kind: 'attachment', attachment: readyTile().record } }];
    if (kind === 'from') entry.from = { sessionId: 'other' };
    if (kind === 'kettu') entry.kettu = true;
    if (kind === 'approval') entry.approval = true;
    const f = page(t, { entries: [entry, { id: 'latest', kind: 'user', content: [{ type: 'text', text: '最新稿' }] }] });
    await f.ui.click('Add');
    await f.ui.click('History');
    const visible = f.ui.texts();
    assert.ok(visible.includes('最新稿'));
    assert.equal(visible.includes('  历史稿  '), kind === 'plain');
    if (kind === 'plain') {
      assert.ok(visible.indexOf('最新稿') < visible.indexOf('  历史稿  '));
      await f.ui.click('  历史稿  ');
      assert.equal(f.store.activeDraft.text, '  历史稿  ');
    }
  });
}

for (const older of [undefined, 'p1']) {
  test(`C-H02 history availability with older=${older}`, async t => {
    const f = page(t, { text: '' });
    f.store.activeThread.older = older;
    f.ui.refresh();
    await f.ui.click('Add');
    assert.equal(Boolean(f.ui.find('History')), older !== undefined);
    if (older) {
      await f.ui.click('History');
      await f.ui.click('Earlier messages');
      await tick();
      assert.equal(f.calls.at(-1).method, 'sessions.page');
      assert.equal(f.calls.at(-1).params.before, 'p1');
    }
  });
}

test('C-H03 choosing history replaces the old draft and closing retains the choice', async t => {
  const f = page(t, { text: '旧稿', entries: [{ id: 'past', kind: 'user', content: [{ type: 'text', text: '历史稿' }] }] });
  await f.ui.click('Add');
  await f.ui.click('History');
  await f.ui.click('历史稿');
  await f.ui.click('Done');
  assert.equal(f.store.activeDraft.text, '历史稿');
  assert.equal(f.calls.length, 0);
});

test('C-H04 Up without slash candidates keeps the draft and does not request history', async t => {
  const f = composer(t, { text: '旧稿', entries: [{ id: 'past', kind: 'user', content: [{ type: 'text', text: '历史稿' }] }] });
  await key(f.ui, 2012);
  assert.equal(f.store.activeDraft.text, '旧稿');
  assert.deepEqual(f.methods(), []);
});

for (const query of ['/com', '/COM', '/com ']) for (const accept of ['Return', 'Tab']) {
  test(`C-H05 slash query=${JSON.stringify(query)} accept=${accept}`, async t => {
    const f = composer(t, { text: '', session: { commands: ['compact', 'compare', 'mycompact'].map(name => ({ name, description: name })) } });
    input(f.ui, query);
    if (query.endsWith(' ')) {
      assert.equal(f.ui.find('compact'), undefined);
      assert.equal(f.ui.find('compare'), undefined);
      assert.equal(f.store.activeDraft.text, query);
      return;
    }
    assert.ok(f.ui.find('compact'));
    assert.ok(f.ui.find('compare'));
    await key(f.ui, accept === 'Return' ? 2054 : 2049);
    assert.equal(f.store.activeDraft.text, '/compact ');
    assert.equal(f.calls.length, 0);
  });
}

for (const focused of [false, true]) for (const folder of [null, '/p']) for (const count of [19, 20]) {
  test(`C-M01 mention focused=${focused}, folder=${folder}, count=${count}`, async t => {
    const f = composer(t, { text: '', session: { projectPath: folder },
      tiles: Array.from({ length: count }, (_, index) => ({ ...readyTile(), key: String(index) })) });
    f.respond = () => ({ paths: ['foo.ts'], folders: [] });
    editor(f.ui).attrs[focused ? 'onFocus' : 'onBlur']?.();
    input(f.ui, '@fo');
    editor(f.ui).attrs.onTextSelectionChange?.(3, 3);
    await tick();
    f.ui.refresh();
    const shown = focused && folder !== null && count === 19;
    assert.equal(Boolean(f.ui.find('foo.ts')), shown);
    if (shown) {
      f.store.connections.get(f.hostId).carriesBytes = false;
      f.ui.instance.canAttach = false;
      f.ui.refresh();
      assert.ok(f.ui.find('foo.ts'));
    }
  });
}

for (const marker of ['@', '＠']) {
  test(`C-M02 ${marker} mention replaces UTF-16 query before caret and keeps trailing text`, async t => {
    const f = composer(t, { text: '', session: { projectPath: '/p' } });
    f.respond = request => request.method === 'files.list' ? { paths: ['foo.ts'] } : readyTile().record;
    let caret;
    f.ui.instance.editor.caretPosition = value => { caret = value; };
    editor(f.ui).attrs.onFocus?.();
    input(f.ui, `😀 ${marker}fo尾`);
    editor(f.ui).attrs.onTextSelectionChange(6, 6);
    await tick();
    f.ui.refresh();
    await f.ui.click('foo.ts');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.activeDraft.text, '😀 @foo.ts 尾');
    assert.equal(caret, 11);
  });
}

for (const query of ['', 'src']) {
  test(`C-M03 mention ${JSON.stringify(query)} caps recent and other file results`, async t => {
    const recent = Array.from({ length: 8 }, (_, i) => `src/recent-${i}.ts`);
    const other = Array.from({ length: 40 }, (_, i) => `src/other-${i}.ts`);
    const f = composer(t, { text: '', session: { projectPath: '/p' }, entries: recent.map((path, i) => ({
      id: 'read-' + i, kind: 'tool', toolCallId: 'tool-' + i, toolName: 'read_file',
      toolKind: i % 2 === 0 ? 'read' : 'edit', locations: [{ path: '/p/' + path }], status: 'completed',
    })) });
    f.respond = () => ({ paths: recent.concat(other) });
    editor(f.ui).attrs.onFocus?.();
    input(f.ui, '@' + query);
    editor(f.ui).attrs.onTextSelectionChange(query.length + 1, query.length + 1);
    await tick();
    f.ui.refresh();
    const labels = new Set(f.ui.texts());
    assert.equal(recent.filter(path => labels.has(path.split('/').at(-1))).length, 6);
    assert.equal(other.filter(path => labels.has(path.split('/').at(-1))).length, query ? 30 : 0);
  });
}

for (const outcome of ['first failure', 'empty', 'refresh failure']) {
  test(`C-M04 file-list ${outcome} preserves cache and retries with bounded backoff`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = composer(t, { text: '', session: { projectPath: '/p' } });
    f.respond = () => ({ paths: outcome === 'refresh failure' ? ['foo.ts'] : [] });
    if (outcome === 'first failure') f.fail = () => Error('list unavailable');
    editor(f.ui).attrs.onFocus?.();
    input(f.ui, '@');
    editor(f.ui).attrs.onTextSelectionChange(1, 1);
    await tick();
    assert.deepEqual(f.methods(), ['files.list']);
    if (outcome === 'empty') {
      for (const delay of [2000, 3000, 5000, 5000]) {
        const before = f.calls.length;
        t.mock.timers.tick(delay - 1);
        await tick();
        assert.equal(f.calls.length, before);
        t.mock.timers.tick(1);
        await tick();
        assert.equal(f.calls.length, before + 1);
      }
    } else {
      f.fail = () => outcome === 'refresh failure' ? Error('refresh failed') : null;
      input(f.ui, '');
      input(f.ui, '@');
      t.mock.timers.tick(2000);
      await tick();
      f.ui.refresh();
      assert.ok(f.calls.length >= 2);
      if (outcome === 'refresh failure') assert.ok(f.ui.find('foo.ts'));
    }
  });
}

for (const outcome of ['success', 'failure', 'late success']) {
  test(`C-M05 file reference ${outcome} and token removal`, async t => {
    const f = composer(t, { text: '', session: { projectPath: '/p' } });
    const upload = Promise.withResolvers();
    f.respond = request => request.method === 'files.list' ? { paths: ['foo.ts'] } : upload.promise;
    editor(f.ui).attrs.onFocus?.();
    input(f.ui, '@fo');
    editor(f.ui).attrs.onTextSelectionChange(3, 3);
    await tick();
    f.ui.refresh();
    await f.ui.click('foo.ts');
    await tick();
    assert.equal(f.store.activeTiles.length, 1);
    if (outcome === 'failure') {
      upload.reject(Error('file unavailable'));
      await tick();
      assert.equal(await f.store.sendMessage(f.id, f.store.activeDraft.text), false);
      assert.ok(f.store.activeTiles[0].error);
    }
    if (outcome === 'success') {
      upload.resolve(readyTile().record);
      await tick();
      assert.deepEqual(f.store.activeTiles.map(tile => tile.record), [readyTile().record]);
      assert.equal(f.store.attachmentBox(f.id, f.hostId).ready, true);
    }
    input(f.ui, '');
    if (outcome === 'late success') upload.resolve(readyTile().record);
    await tick();
    assert.deepEqual(f.store.activeTiles, []);
    if (outcome !== 'failure') {
      assert.equal(f.calls.at(-1).method, 'attachments.remove');
      assert.deepEqual(f.calls.at(-1).params, { id: readyTile().record.id });
    }
  });
}

test('C-M06 a plugin failure is visible for the current query', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = composer(t, { text: '', session: { projectPath: '/p' } });
  f.respond = request => {
    if (request.method === 'files.list') return { paths: [], folders: [] };
    if (request.method === 'plugins.refs') return { plugins: [{ pluginId: 'p', name: 'Plugin', title: 'Plugin',
      mentions: [{ id: 'source', title: { en: 'Items' } }], links: [] }] };
    return { ok: false, error: { code: 'unavailable' } };
  };
  editor(f.ui).attrs.onFocus?.();
  input(f.ui, '@C');
  editor(f.ui).attrs.onTextSelectionChange(2, 2);
  await tick();
  t.mock.timers.tick(180);
  await tick();
  f.ui.refresh();
  assert.ok(f.ui.find("Plugin couldn't answer"));
  assert.equal(f.store.activeDraft.text, '@C');
});

for (const changeAfter of [100, 200]) {
  test(`C-M06 plugin query changes after ${changeAfter}ms, ignores stale A and caps each group`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = composer(t, { text: '', session: { projectPath: '/p' } });
    const pendingA = Promise.withResolvers();
    f.respond = request => {
      if (request.method === 'files.list') return { paths: [], folders: [] };
      if (request.method === 'plugins.refs') return { plugins: [{ pluginId: 'p', name: 'Plugin', title: 'Plugin',
        mentions: ['one', 'two'].map(id => ({ id, title: { en: id } })), links: [] }] };
      if (request.method === 'plugins.mentionSearch') {
        if (request.params.query === 'A') return pendingA.promise;
        if (request.params.query === 'C') return { ok: false, error: { code: 'unavailable' } };
        return { ok: true, items: Array.from({ length: 10 }, (_, i) => ({
          id: 'b' + i, title: `B ${request.params.source} item ${i}`,
        })), truncated: false };
      }
      return null;
    };
    editor(f.ui).attrs.onFocus?.();
    input(f.ui, '@A');
    editor(f.ui).attrs.onTextSelectionChange(2, 2);
    await tick();
    t.mock.timers.tick(changeAfter);
    await tick();
    const startedA = f.calls.filter(call => call.method === 'plugins.mentionSearch' && call.params.query === 'A');
    input(f.ui, '@B');
    editor(f.ui).attrs.onTextSelectionChange(2, 2);
    t.mock.timers.tick(180);
    await tick();
    pendingA.resolve({ ok: true, items: [{ id: 'a', title: 'Stale A' }], truncated: false });
    await tick();
    f.ui.refresh();
    assert.equal(startedA.length, changeAfter < 180 ? 0 : 2);
    assert.deepEqual(f.calls.filter(call => call.method === 'plugins.mentionSearch' && call.params.query === 'B')
      .map(call => call.params).sort((a, b) => a.source.localeCompare(b.source)), [
      { pluginId: 'p', source: 'one', query: 'B' }, { pluginId: 'p', source: 'two', query: 'B' },
    ]);
    assert.equal(f.ui.find('Stale A'), undefined);
    for (const source of ['one', 'two']) {
      assert.equal(new Set(f.ui.texts().filter(text => text.startsWith(`B ${source} item `))).size, 6);
    }
    input(f.ui, '@C');
    editor(f.ui).attrs.onTextSelectionChange(2, 2);
    t.mock.timers.tick(180);
    await tick();
    f.ui.refresh();
    assert.ok(f.ui.find("Plugin couldn't answer"));
  });
}
