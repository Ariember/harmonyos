import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeBoundary, emit } from './parity/workspace-native.mjs';
import { USER_AUTH_SUCCESS, USER_AUTH_CANCELED, USER_AUTH_FAIL } from '../main/ets/state/SecurityLockModel.ts';
import {
  workspace, panel, shown, enabled, change, requested, settle, failure, folder, sessionId,
} from './parity/workspace-fixture.mjs';

const terminal = (extra = {}) => ({ id: 'terminal-1', projectPath: folder, shell: 'zsh', title: 'Shell one',
  busy: false, exitCode: null, createdAt: 1, sessionId, ...extra });
const device = (extra = {}) => ({ id: 'android:emulator-5554', platform: 'android', kind: 'emulator',
  name: 'Pixel Test', state: 'booted', sessionId, input: true, problems: [], ...extra });
const screen = { width: 400, height: 800, orientation: 'portrait', codec: 'avc1.640033' };

function surfaces(t, options = {}) {
  const f = workspace(t, { ...options, replies: {
    'terminals.list': [terminal()], 'terminals.attach': { replay: 'shell ready' },
    'devices.environment': { platform: 'darwin', ios: true, iosStream: true, android: true, problems: [] },
    'devices.list': [], 'devices.watch': { screen }, 'devices.frame': { frame: null },
    'devices.appearance': { appearance: 'light' }, 'artifacts.list': [], ...options.replies,
  } });
  f.store.hosts[0] = { ...f.store.hosts[0], terminal: true };
  f.store.syncSelection();
  return f;
}

test('Y12 empty surfaces creates exactly one terminal owned by this session and worktree', async t => {
  const f = surfaces(t, { replies: { 'terminals.list': [], 'terminals.create': terminal() } });
  const ui = await panel(f, 'Terminals and devices');
  requested(f, 'terminals.create', { projectPath: folder, sessionId });
  assert.equal(f.requests('terminals.create').length, 1);
  shown(ui, 'Shell one');
});

for (const action of ['New terminal', 'Rename', 'Reference in conversation']) {
  test(`Y12 terminal ${action} targets the selected terminal`, async t => {
    const f = surfaces(t, { replies: {
      'terminals.create': terminal({ id: 'terminal-2', title: 'Shell two' }),
      'terminals.rename': terminal({ name: 'Build shell' }),
    } });
    const ui = await panel(f, 'Terminals and devices');
    if (action === 'New terminal') await ui.click('New terminal or device');
    else await ui.longPress('Shell one');
    await ui.click(action);
    if (action === 'Rename') {
      await change(ui, 'Terminal name', 'Build shell');
      await ui.click('Rename');
      await settle(ui);
      requested(f, 'terminals.rename', { id: 'terminal-1', name: 'Build shell' });
      shown(ui, 'Build shell');
    } else if (action === 'New terminal') {
      await settle(ui);
      requested(f, 'terminals.create', { projectPath: folder, sessionId });
      shown(ui, 'Shell two');
    } else assert.ok(f.store.activeDraft.text.includes('terminal-1'));
  });
}

for (const fallback of ['terminal', 'device']) {
  test(`Y12 removing the active terminal selects the first available ${fallback}`, async t => {
    const f = surfaces(t, { replies: {
      'terminals.list': fallback === 'terminal' ? [terminal(), terminal({ id: 'terminal-2', title: 'Shell two' })] : [terminal()],
      'devices.list': [device()], 'terminals.kill': null,
    } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.longPress('Shell one');
    await ui.click('Close');
    f.client.receive({ type: 'event', event: { type: 'terminal.removed', id: 'terminal-1' } });
    await settle(ui);
    requested(f, 'terminals.kill', { id: 'terminal-1' });
    if (fallback === 'terminal') requested(f, 'terminals.attach', { id: 'terminal-2' });
    else requested(f, 'devices.watch', { deviceId: device().id, sessionId });
  });
}

for (const [control, label, method] of [
  ['agent', 'Take over', 'terminals.takeOver'], ['you', 'Hand back', 'terminals.handBack'],
]) {
  test(`Y13 ${label} operates on the held terminal`, async t => {
    const f = surfaces(t, { replies: { 'terminals.list': [terminal({ control: { kind: control }, owner: { sessionId, agentId: 'codex' } })],
      [method]: true } });
    const ui = await panel(f, 'Terminals and devices');
    shown(ui, label);
    await ui.click(label);
    await settle(ui);
    requested(f, method, { id: 'terminal-1' });
    f.client.receive({ type: 'event', event: { type: 'terminal.info', info: terminal({
      control: { kind: control === 'agent' ? 'you' : 'agent' }, owner: { sessionId, agentId: 'codex' },
    }) } });
    await settle(ui);
    shown(ui, control === 'agent' ? 'Hand back' : 'Take over');
  });
}

test('Y13 Ctrl-C sends one interrupt to the selected terminal', async t => {
  const f = surfaces(t, { replies: { 'terminals.list': [terminal({ busy: true })], 'terminals.input': null } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Stop');
  await settle(ui);
  requested(f, 'terminals.input', { id: 'terminal-1', data: '\u0003' });
  assert.equal(f.requests('terminals.input').length, 1);
});

test('Y13 stopping agent control revokes only this terminal access', async t => {
  const f = surfaces(t, { replies: { 'terminals.list': [terminal({ agentAllowed: true })], 'terminals.revokeAccess': null } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.longPress('Shell one');
  await ui.click('Stop Codex using it');
  requested(f, 'terminals.revokeAccess', { sessionId, terminalId: 'terminal-1' });
});

test('Y13 password-waiting terminal explains the private input path', async t => {
  const f = surfaces(t, { replies: { 'terminals.list': [terminal({ waiting: 'password' })] } });
  const ui = await panel(f, 'Terminals and devices');
  shown(ui, 'Type the password here and press Enter');
  assert.ok(ui.texts().some(text => text.includes('It stays hidden as you type')));
});

test('Y18 a late old-device watch cannot replace the selected device screen', async t => {
  let resolveOld;
  const oldWatch = new Promise(resolve => { resolveOld = resolve; });
  const f = surfaces(t, { replies: {
    'devices.list': [device(), device({ id: 'android:second', name: 'Other Pixel' })],
    'devices.watch': params => params.deviceId === device().id ? oldWatch : { screen: { ...screen, width: 800, height: 400 } },
    'devices.unwatch': null,
  } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  await ui.click('Other Pixel');
  await settle(ui);
  requested(f, 'devices.watch', { deviceId: 'android:second', sessionId });
  const visible = ui.texts();
  resolveOld({ screen });
  await settle(ui);
  assert.deepEqual(ui.texts(), visible, 'The late watch must leave the current device selection intact');
  requested(f, 'devices.unwatch', { deviceId: device().id, sessionId });
});

test('Y21 switching devices stops the old recording before accepting new frames', async t => {
  const native = nativeBoundary();
  const f = surfaces(t, { native, replies: {
    'devices.list': [device(), device({ id: 'android:second', name: 'Other Pixel' })], 'devices.unwatch': null,
    'devices.ack': null,
  } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  await ui.click('More');
  await ui.click('Record');
  frame(f, 'description', 1, avcDescription);
  frame(f, 'key', 2, avcKey);
  await settle(ui);
  await ui.click('Other Pixel');
  await settle(ui);
  requested(f, 'devices.unwatch', { deviceId: device().id, sessionId });
  assert.equal(native.album.length, 1, 'Switching saves the recording of the old device');
  assert.equal(native.album[0].saved, true);
  frame(f, 'description', 1, avcDescription, 'android:second');
  frame(f, 'key', 2, avcKey, 'android:second');
  frame(f, 'key', 3, avcKey);
  await settle(ui);
  assert.equal(native.album.length, 1, 'Frames after switching cannot append another recording');
  await ui.click('More');
  shown(ui, 'Record');
  assert.equal(ui.find('Stop recording'), undefined);
});

for (const mode of ['exited', 'stale', 'busy', 'rename-legacy']) {
  test(`Y14 ${mode} terminal recovery preserves identity and confirms process termination`, async t => {
    const f = surfaces(t, { replies: {
      'terminals.list': [terminal({ exitCode: mode === 'exited' ? 0 : null, busy: mode === 'busy' })],
      'terminals.attach': mode === 'stale' ? failure('not_found', 'Terminal ended') : { replay: 'old output' },
      'terminals.restart': terminal(), 'terminals.create': terminal({ id: 'replacement' }), 'terminals.kill': null,
      'terminals.rename': failure('unknown_method'),
    } });
    const ui = await panel(f, 'Terminals and devices');
    if (mode === 'busy') {
      await ui.longPress('Shell one');
      await ui.click('Close');
      assert.equal(f.requests('terminals.kill').length, 0);
      await ui.click('End process');
      requested(f, 'terminals.kill', { id: 'terminal-1' });
    } else if (mode === 'rename-legacy') {
      await ui.longPress('Shell one');
      await ui.click('Rename');
      await change(ui, 'Terminal name', 'Local shell');
      await ui.click('Rename');
      await settle(ui);
      requested(f, 'terminals.rename', { id: 'terminal-1', name: 'Local shell' });
      shown(ui, 'Local shell');
    } else {
      shown(ui, mode === 'exited' ? 'Exited with code 0' : 'Terminal stopped unexpectedly');
      await ui.click('Restart');
      await settle(ui);
      requested(f, mode === 'stale' ? 'terminals.create' : 'terminals.restart',
        mode === 'stale' ? { projectPath: folder, sessionId } : { id: 'terminal-1' });
    }
  });
}

for (const error of ['host_restarted', 'unavailable']) {
  test(`Y15 attach ${error} ${error === 'host_restarted' ? 'relists and replays' : 'keeps a stale screen'}`, async t => {
    let attaches = 0;
    const f = surfaces(t, { replies: {
      'terminals.attach': () => ++attaches === 1 ? failure(error) : { replay: 'replayed after reconnect' },
    } });
    const ui = await panel(f, 'Terminals and devices');
    if (error === 'host_restarted') {
      assert.ok(f.requests('terminals.list').length >= 2);
      assert.equal(attaches, 2);
      shown(ui, 'replayed after reconnect');
    } else shown(ui, 'Terminal stopped unexpectedly');
  });
}

test('Y15 late terminal output cannot overwrite the newly selected terminal', async t => {
  const f = surfaces(t, { replies: {
    'terminals.list': [terminal(), terminal({ id: 'terminal-2', title: 'Shell two' })],
    'terminals.attach': params => ({ replay: params.id === 'terminal-1' ? 'first replay' : 'second replay' }),
  } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Shell two');
  await settle(ui);
  f.client.receive({ type: 'event', event: { type: 'terminal.data', id: 'terminal-1', data: 'late first output' } });
  await settle(ui);
  shown(ui, 'second replay');
  assert.equal(ui.find('late first output'), undefined);
});

test('Y16 terminal lock covers content after returning from more than five minutes away', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const f = surfaces(t);
  const ui = await panel(f, 'Terminals and devices');
  // The platform authentication continuation is outside this headless harness.
  // This assertion covers the pre-authentication content/input gate.
  f.store.connections.clear();
  f.store.setForeground(false);
  t.mock.timers.tick(300_001);
  f.store.setForeground(true);
  ui.refresh();
  shown(ui, 'Terminal locked', 'Unlock');
  assert.equal(ui.find('shell ready'), undefined);
  assert.equal(f.requests('terminals.input').length, 0);
});

for (const state of ['free', 'own', 'other', 'unavailable']) {
  test(`Y17 device ${state} is filtered or opened according to its actual owner`, async t => {
    const info = device({ sessionId: state === 'free' ? null : state === 'other' ? 'other-session' : sessionId,
      state: state === 'unavailable' ? 'unavailable' : 'booted' });
    const f = surfaces(t, { replies: { 'devices.list': [info], 'devices.open': device() } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('New terminal or device');
    if (state === 'other') assert.equal(ui.find('Pixel Test'), undefined);
    else {
      enabled(ui, 'Pixel Test', state !== 'unavailable');
      await ui.click('Pixel Test');
      await settle(ui);
      if (state === 'free') requested(f, 'devices.open', { deviceId: info.id, sessionId });
      if (state === 'own') requested(f, 'devices.watch', { deviceId: info.id, sessionId });
      if (state === 'unavailable') assert.equal(f.requests('devices.open').length, 0);
    }
  });
}

for (const error of ['unknown_method', 'forbidden', 'unavailable']) {
  test(`Y17 environment ${error} leaves terminals usable and hides device additions`, async t => {
    const f = surfaces(t, { replies: { 'devices.environment': failure(error) } });
    const ui = await panel(f, 'Terminals and devices');
    shown(ui, 'Shell one');
    await ui.click('New terminal or device');
    shown(ui, 'New terminal');
    assert.equal(ui.find('Pixel Test'), undefined);
    assert.equal(f.requests('devices.open').length, 0);
  });
}

test('Y18 boot receipt replaces the AVD id with the running id for watch and input', async t => {
  const f = surfaces(t, { replies: {
    'devices.list': [device({ id: 'avd:Pixel_Test', state: 'shutdown', sessionId: null })],
    'devices.open': device(), 'devices.input': null,
  } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('New terminal or device');
  await ui.click('Pixel Test');
  await settle(ui);
  requested(f, 'devices.open', { deviceId: 'avd:Pixel_Test', sessionId });
  requested(f, 'devices.watch', { deviceId: device().id, sessionId });
  await ui.click('Hardware keys');
  await ui.click('Home');
  requested(f, 'devices.input', { deviceId: device().id, sessionId, input: { type: 'button', button: 'home' } });
});

for (const [label, method, extra] of [
  ['Stop', 'devices.stopAgent', {}], ['Hand back', 'devices.handBack', {}],
  ['Dark', 'devices.setAppearance', { appearance: 'dark' }],
]) {
  test(`Y19 ${label} addresses only the selected device and session`, async t => {
    const f = surfaces(t, { replies: { 'devices.list': [device({ operator: {
      user: label === 'Hand back', sessionId: label === 'Hand back' ? null : sessionId, agentName: 'Codex',
    } })], [method]: null } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('Pixel Test');
    if (label === 'Dark') await ui.click('More');
    await ui.click(label);
    await settle(ui);
    requested(f, method, { deviceId: device().id, sessionId, ...extra });
  });
}

for (const input of [true, false]) {
  test(`Y19 input=${input} gates keyboard and hardware keys`, async t => {
    const f = surfaces(t, { replies: { 'devices.list': [device({ input, problems: input ? [] : ['ios-27-for-input'] })],
      'devices.input': null } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('Pixel Test');
    await ui.click('More');
    enabled(ui, 'Hardware keys', input);
    if (input) {
      await ui.click('Hardware keys');
      await ui.click('Home');
      requested(f, 'devices.input', { deviceId: device().id, sessionId, input: { type: 'button', button: 'home' } });
    } else assert.equal(f.requests('devices.input').length, 0);
  });
}

test('Y19 failed appearance update restores the last confirmed appearance', async t => {
  const f = surfaces(t, { replies: { 'devices.list': [device()],
    'devices.setAppearance': failure('unavailable', 'Appearance unavailable') } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  await ui.click('More');
  await ui.click('Dark');
  await settle(ui);
  requested(f, 'devices.setAppearance', { deviceId: device().id, sessionId, appearance: 'dark' });
  shown(ui, 'Appearance unavailable');
  await ui.click('More');
  const light = ui.find('Light');
  assert.ok(light);
  assert.equal(light.attrs.selected, true);
});

for (const leave of ['page', 'background', 'switch']) {
  test(`Y20 ${leave} releases the selected device subscription`, async t => {
    const f = surfaces(t, { replies: {
      'devices.list': [device(), device({ id: 'android:emulator-5556', name: 'Other Pixel' })], 'devices.unwatch': null,
    } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('Pixel Test');
    await settle(ui);
    requested(f, 'devices.watch', { deviceId: device().id, sessionId });
    if (leave === 'switch') await ui.click('Other Pixel');
    else if (leave === 'page') await ui.click('Back');
    else {
      f.store.connections.clear();
      f.store.setForeground(false);
    }
    await settle(ui);
    requested(f, 'devices.unwatch', { deviceId: device().id, sessionId });
  });
}

test('Y20 unavailable input restarts from a keyframe and limits repeated recovery to one second', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const f = surfaces(t, { replies: { 'devices.list': [device()], 'devices.input': failure('unavailable') } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  await ui.click('Hardware keys');
  const watches = f.requests('devices.watch').length;
  await ui.click('Home');
  await settle(ui);
  assert.equal(f.requests('devices.watch').length, watches + 1);
  await ui.click('Home');
  await settle(ui);
  assert.equal(f.requests('devices.watch').length, watches + 1);
  t.mock.timers.tick(1000);
  await ui.click('Home');
  await settle(ui);
  assert.equal(f.requests('devices.watch').length, watches + 2);
});

test('Y21 screenshot request failure cannot report an album save', async t => {
  const f = surfaces(t, { replies: { 'devices.list': [device()],
    'devices.screenshot': failure('unavailable', 'Screenshot unavailable') } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  await ui.click('More');
  await ui.click('Screenshot');
  await settle(ui);
  requested(f, 'devices.screenshot', { deviceId: device().id, sessionId });
  shown(ui, 'Screenshot unavailable');
  assert.equal(ui.find('Screenshot saved to Photos'), undefined);
});

test('Y21 a recording with no decoded frames reports failure when stopped', async t => {
  const f = surfaces(t, { replies: { 'devices.list': [device()] } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  await ui.click('More');
  await ui.click('Record');
  await ui.click('Stop recording');
  await settle(ui);
  shown(ui, 'Nothing was recorded: the screen sent no picture.');
  assert.equal(ui.find('Recording saved to Photos'), undefined);
});

for (const kind of ['emulator', 'physical']) {
  for (const shutdown of [false, true]) {
    test(`Y22 ${kind} ${shutdown ? 'explicit shutdown' : 'disconnect'} preserves host ownership semantics`, async t => {
      const f = surfaces(t, { replies: { 'devices.list': [device({ kind })], 'devices.close': null } });
      const ui = await panel(f, 'Terminals and devices');
      await ui.click('Pixel Test');
      await ui.click('More');
      if (shutdown && kind === 'physical') {
        assert.equal(ui.find('Shut down'), undefined);
        assert.equal(f.requests('devices.close').length, 0);
      } else {
        await ui.click(shutdown ? 'Shut down' : 'Disconnect');
        await settle(ui);
        requested(f, 'devices.close', { deviceId: device().id, sessionId, shutdown });
      }
    });
  }
}

for (const last of ['terminal', 'device']) {
  test(`Y12 returning to surfaces prefers the last selected ${last} over the first terminal`, async t => {
    const f = surfaces(t, { replies: {
      'terminals.list': [terminal(), terminal({ id: 'terminal-2', title: 'Shell two' })],
      'devices.list': [device()], 'devices.unwatch': null,
    } });
    let ui = await panel(f, 'Terminals and devices');
    await ui.click(last === 'terminal' ? 'Shell two' : 'Pixel Test');
    await settle(ui);
    await ui.click('Back');
    const before = f.calls.length;
    ui = await panel(f, 'Terminals and devices');
    const activations = f.calls.slice(before).filter(call => ['terminals.attach', 'devices.watch'].includes(call.method));
    assert.ok(activations.length);
    assert.equal(activations.at(-1).params[last === 'terminal' ? 'id' : 'deviceId'],
      last === 'terminal' ? 'terminal-2' : device().id);
    assert.equal(f.requests('terminals.create').length, 0);
  });
}

test('Y13 agent-held input is blocked until takeover and blocked again after hand back', async t => {
  const info = kind => terminal({ control: { kind }, owner: { sessionId, agentId: 'codex' } });
  const f = surfaces(t, { replies: { 'terminals.list': [info('agent')],
    'terminals.takeOver': true, 'terminals.handBack': true, 'terminals.input': null } });
  const ui = await panel(f, 'Terminals and devices');
  shown(ui, 'Take over to type here');
  const key = { type: 'Down', keyCode: 2017, keyText: 'a', unicode: 97 };
  await emit(ui, 'Web', 'onKeyEvent', key);
  assert.equal(f.requests('terminals.input').length, 0);
  await ui.click('Take over');
  requested(f, 'terminals.takeOver', { id: 'terminal-1' });
  f.client.receive({ type: 'event', event: { type: 'terminal.info', info: info('you') } });
  await settle(ui);
  await emit(ui, 'Web', 'onKeyEvent', key);
  await settle(ui);
  requested(f, 'terminals.input', { id: 'terminal-1', data: 'a' });
  assert.equal(f.requests('terminals.input').length, 1);
  await ui.click('Hand back');
  requested(f, 'terminals.handBack', { id: 'terminal-1' });
  f.client.receive({ type: 'event', event: { type: 'terminal.info', info: info('agent') } });
  await settle(ui);
  await emit(ui, 'Web', 'onKeyEvent', key);
  assert.equal(f.requests('terminals.input').length, 1);
});

test('Y13 password entry reaches the terminal without appearing in readable UI or the conversation draft', async t => {
  const f = surfaces(t, { replies: { 'terminals.list': [terminal({ waiting: 'password', control: { kind: 'asks' },
    owner: { sessionId, agentId: 'codex' } })], 'terminals.input': null } });
  const ui = await panel(f, 'Terminals and devices');
  shown(ui, 'Type the password here and press Enter');
  for (const keyText of ['s', '3', 'c', 'r', 'e', 't', '\r']) {
    await emit(ui, 'Web', 'onKeyEvent', { type: 'Down', keyText, unicode: keyText.charCodeAt(0) });
  }
  await settle(ui);
  assert.equal(f.requests('terminals.input').map(call => call.params.data).join(''), 's3cret\r');
  assert.ok(f.requests('terminals.input').every(call => call.params.id === 'terminal-1'));
  assert.equal(ui.texts().join('').includes('s3cret'), false);
  assert.equal(f.store.activeDraft.text.includes('s3cret'), false);
  assert.equal(f.requests('sessions.prompt').length, 0);
});

for (const confirm of [false, true]) {
  test(`Y13 terminal output link ${confirm ? 'opens after confirmation' : 'cancel leaves the app in place'}`, async t => {
    const url = 'https://example.test/terminal-result';
    const f = surfaces(t, { replies: { 'terminals.attach': { replay: `${url}\r\n` } } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click(url);
    assert.deepEqual(ui.links, []);
    shown(ui, 'Open this link?', url, 'Open', 'Cancel');
    await ui.click(confirm ? 'Open' : 'Cancel');
    await settle(ui);
    assert.deepEqual(ui.links, confirm ? [url] : []);
  });
}

test('Y15 reconnect reattaches the selected terminal and replaces its replay before new output', async t => {
  const f = surfaces(t);
  const ui = await panel(f, 'Terminals and devices');
  shown(ui, 'shell ready');
  const before = f.requests('terminals.attach').length;
  f.store.hosts[0] = { ...f.store.hosts[0], signal: 'offline' };
  f.store.syncSelection();
  await settle(ui);
  f.replies.set('terminals.attach', { replay: 'fresh replay' });
  f.store.hosts[0] = { ...f.store.hosts[0], signal: 'connected' };
  f.store.syncSelection();
  await settle(ui);
  assert.equal(f.requests('terminals.attach').length, before + 1);
  requested(f, 'terminals.attach', { id: 'terminal-1' });
  f.client.receive({ type: 'event', event: { type: 'terminal.data', id: 'terminal-1', data: '\r\nnew output' } });
  await settle(ui);
  shown(ui, 'fresh replay', 'new output');
  assert.equal(ui.find('shell ready'), undefined);
});

for (const [outcome, code] of [['cancelled', USER_AUTH_CANCELED], ['failed', USER_AUTH_FAIL], ['confirmed', USER_AUTH_SUCCESS]]) {
  test(`Y16 terminal authentication ${outcome} gates content and supports a manual retry`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
    const native = nativeBoundary();
    const f = surfaces(t, { native, replies: { 'terminals.input': null } });
    const ui = await panel(f, 'Terminals and devices');
    f.store.connections.clear();
    f.store.setForeground(false);
    t.mock.timers.tick(300_001);
    await settle(ui);
    assert.equal(native.auth.length, 0, 'Background time must not launch authentication');
    f.store.setForeground(true);
    await settle(ui);
    shown(ui, 'Terminal locked');
    assert.equal(ui.find('shell ready'), undefined);
    assert.equal(native.auth.length, 1);
    native.completeAuth(code);
    await settle(ui);
    if (code !== USER_AUTH_SUCCESS) {
      shown(ui, 'Terminal locked', 'Unlock');
      assert.equal(ui.find('shell ready'), undefined);
      await emit(ui, 'Web', 'onKeyEvent', { type: 'Down', keyText: 'a', unicode: 97 });
      assert.equal(f.requests('terminals.input').length, 0);
      t.mock.timers.tick(10_000);
      await settle(ui);
      assert.equal(native.auth.length, 1, 'A declined prompt waits for an explicit retry');
      const retry = ui.click('Unlock');
      assert.equal(native.auth.length, 2);
      native.completeAuth(USER_AUTH_SUCCESS);
      await retry;
      await settle(ui);
    }
    assert.equal(ui.find('Terminal locked'), undefined);
    shown(ui, 'shell ready');
    await emit(ui, 'Web', 'onKeyEvent', { type: 'Down', keyText: 'a', unicode: 97 });
    requested(f, 'terminals.input', { id: 'terminal-1', data: 'a' });
  });
}

// Real AVC records from iOS MobileDeviceTests, encoded by VideoToolbox at 64x48.
const avcDescription = 'AWQAC//hAAwnZAALrFaDDeBBhlABAAQo7jyw/fj4AA==';
const avcKey = 'AAAANQYFLUdWStxcTEM/lO/FETzRQ6gBAAADAAEDAAADAAECAAHmAAsAAAMAAAMAAGQKDAORKwGAAAAAoiW4IB/V2fUD9eX4Kyu9UXCT34ybbNg3gNNC5IxSbzSj0UOlUy2t68RzxV1lvKSAglbj5n3Zjt0Hfw986gAiXSHUCNR/4I/3Vfr7me13Gzqm9VyC8/yZdy8V1uaJQg/lXhxtpl87VQR6/Ma32aQlzJLAprdH7AWu6kMGUzL02xmQAFwx3K9vp89h4BAoyrMV3+sP8tn4rvQAN2pg6e8CQsb/gA==';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2l9sAAAAASUVORK5CYII=';

function frame(f, kind, seq, data, deviceId = device().id) {
  f.client.receive({ type: 'event', event: { type: 'device.frame', deviceId, kind, seq, data } });
}

test('Y18 frame acknowledgements use the boot receipt running ID and ignore late frames after switching', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  const f = surfaces(t, { replies: { 'devices.list': [device({ id: 'avd:Pixel_Test', state: 'shutdown', sessionId: null }),
    device({ id: 'android:second', name: 'Other Pixel' })], 'devices.open': device(), 'devices.ack': null,
    'devices.unwatch': null } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('New terminal or device');
  await ui.click('Pixel Test');
  await settle(ui);
  requested(f, 'devices.watch', { deviceId: device().id, sessionId });
  frame(f, 'description', 1, avcDescription);
  frame(f, 'key', 2, avcKey);
  t.mock.timers.tick(20);
  await settle(ui);
  requested(f, 'devices.ack', { deviceId: device().id, sessionId, seq: 2 });
  await ui.click('Other Pixel');
  await settle(ui);
  const acks = f.requests('devices.ack').length;
  const visible = ui.texts();
  frame(f, 'key', 999, avcKey);
  t.mock.timers.tick(20);
  await settle(ui);
  assert.equal(f.requests('devices.ack').length, acks);
  assert.deepEqual(ui.texts(), visible);
  requested(f, 'devices.unwatch', { deviceId: device().id, sessionId });
});

for (const mode of ['touch', 'keyboard-text', 'keyboard-key']) {
  test(`Y19 ${mode} emits the selected device's ordered input with session identity`, async t => {
    const f = surfaces(t, { replies: { 'devices.list': [device()], 'devices.input': null } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('Pixel Test');
    let expected;
    if (mode === 'touch') {
      const target = ui.nodes().find(node => typeof node.attrs.onTouch === 'function');
      assert.ok(target, 'A device screen must accept touch events');
      assert.equal(typeof target.attrs.onAreaChange, 'function');
      target.attrs.onAreaChange({}, { width: 400, height: 800, position: { x: 0, y: 0 } });
      expected = [];
      for (const [type, phase, x, y] of [['Down', 'begin', 100, 200], ['Move', 'move', 200, 400], ['Up', 'end', 200, 400]]) {
        await target.attrs.onTouch({ type, touches: [{ id: 0, x, y }], changedTouches: [{ id: 0, x, y }] });
        await settle(ui);
        expected.push({ type: 'touch', phase, x: x / 400, y: y / 800, finger: 0 });
      }
    } else {
      await ui.click('More');
      await ui.click('Type on the device');
      if (mode === 'keyboard-text') {
        await emit(ui, 'TextInput', 'onChange', '你好');
        expected = [{ type: 'text', text: '你好' }];
      } else {
        for (const type of ['Down', 'Up']) await emit(ui, 'TextInput', 'onKeyEvent', { type, keyCode: 2054, keyText: '\r' });
        expected = [{ type: 'key', phase: 'down', code: 'Enter' }, { type: 'key', phase: 'up', code: 'Enter' }];
      }
    }
    await settle(ui);
    assert.deepEqual(f.requests('devices.input').map(call => call.params),
      expected.map(input => ({ deviceId: device().id, sessionId, input })));
  });
}

test('Y19 unavailable touch input explains the device problem and emits no input', async t => {
  const f = surfaces(t, { replies: { 'devices.list': [device({ platform: 'ios', input: false, problems: ['ios-27-for-input'] })] } });
  const ui = await panel(f, 'Terminals and devices');
  await ui.click('Pixel Test');
  shown(ui, 'Touch input from here needs iOS 27; before that, only agents can operate the device.');
  await ui.click('More');
  assert.equal(ui.find('Type on the device'), undefined);
  assert.equal(f.requests('devices.input').length, 0);
});

for (const fault of ['decoder', 'ack']) {
  test(`Y20 ${fault} failure re-watches once per second for a keyframe`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
    const f = surfaces(t, { replies: { 'devices.list': [device()],
      'devices.ack': fault === 'ack' ? failure('unavailable') : null } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('Pixel Test');
    await settle(ui);
    const before = f.requests('devices.watch').length;
    for (const [index, advance] of [0, 0, 1001].entries()) {
      t.mock.timers.tick(advance);
      frame(f, 'description', index * 2, avcDescription);
      // The truncated key access unit is deliberately invalid for decode-error recovery.
      frame(f, 'key', index * 2 + 1, fault === 'decoder' ? 'AAAAAQ==' : avcKey);
      t.mock.timers.tick(20);
      await settle(ui);
      assert.equal(f.requests('devices.watch').length, before + (index < 2 ? 1 : 2));
      requested(f, 'devices.watch', { deviceId: device().id, sessionId });
    }
  });
}

for (const media of ['screenshot', 'recording']) {
  for (const outcome of ['saved', 'permission-denied', 'save-failed']) {
    test(`Y21 ${media} ${outcome} reflects the actual native album result`, async t => {
      let finishSave;
      const savePending = new Promise(resolve => { finishSave = resolve; });
      t.after(() => finishSave());
      const native = nativeBoundary({ denied: outcome === 'permission-denied', saveError: outcome === 'save-failed', savePending });
      const f = surfaces(t, { native, replies: { 'devices.list': [device()], 'devices.screenshot': { png }, 'devices.ack': null } });
      const ui = await panel(f, 'Terminals and devices');
      await ui.click('Pixel Test');
      await ui.click('More');
      let action;
      if (media === 'screenshot') action = ui.click('Screenshot');
      else {
        await ui.click('Record');
        frame(f, 'description', 1, avcDescription);
        frame(f, 'key', 2, avcKey);
        await settle(ui);
        await ui.click('More');
        action = ui.click('Stop recording');
      }
      await settle(ui);
      const success = media === 'screenshot' ? 'Screenshot saved to Photos' : 'Recording saved to Photos';
      assert.equal(ui.find(success), undefined, 'Saving must finish before the success message');
      if (outcome === 'saved') {
        assert.equal(native.album.length, 1);
        assert.equal(native.album[0].saved, false);
        finishSave();
        await action;
        await settle(ui);
        assert.equal(native.album[0].saved, true);
        assert.equal(native.album[0].request.photoType, media === 'screenshot' ? 1 : 2);
        assert.equal(native.album[0].request.resources.length, 1);
        shown(ui, success);
      } else {
        await action;
        assert.equal(native.album.some(item => item.saved), false);
        assert.equal(ui.find(success), undefined);
        assert.ok(ui.texts().some(text => text.includes(outcome === 'permission-denied' ? 'permission' : 'Album write failed')),
          'The failed native save must produce visible feedback');
      }
    });
  }
}

for (const bootedByHost of [false, true]) {
  test(`Y22 disconnect bootedByHost=${bootedByHost} leaves shutdown policy to the host`, async t => {
    const f = surfaces(t, { replies: { 'devices.list': [device({ bootedByHost })], 'devices.close': null, 'devices.unwatch': null } });
    const ui = await panel(f, 'Terminals and devices');
    await ui.click('Pixel Test');
    await ui.click('More');
    await ui.click('Disconnect');
    await settle(ui);
    assert.deepEqual(f.requests('devices.close').map(call => call.params), [{ deviceId: device().id, sessionId, shutdown: false }]);
    f.client.receive({ type: 'event', event: { type: 'devices.changed', devices: [device({ sessionId: null,
      bootedByHost, state: bootedByHost ? 'shutdown' : 'booted' })] } });
    await settle(ui);
    assert.equal(f.requests('devices.close').length, 1);
    assert.equal(ui.find('Hand back'), undefined);
  });
}
