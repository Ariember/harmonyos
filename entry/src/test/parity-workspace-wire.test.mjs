import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeBoundary } from './parity/workspace-native.mjs';
import { workspace, failure, folder, sessionId } from './parity/workspace-fixture.mjs';
import { parseModelRequestsOverview } from '../main/ets/state/SessionInfoModel.ts';
import { parseHostWelcome } from '../../../kettu_kit/src/main/ets/protocol/HostConnection.ts';
import { PROTOCOL_VERSION } from '../../../kettu_kit/src/main/ets/protocol/ProtocolTypes.ts';
import {
  mapUserAuthResultCode, USER_AUTH_SUCCESS, USER_AUTH_CANCELED, USER_AUTH_FAIL,
  shouldLockOnForeground, LOCK_TIMEOUT_5_MIN,
} from '../main/ets/state/SecurityLockModel.ts';

// These independently execute the transport/error boundary. Passing them does
// not establish the panel interaction assertions in the other workspace files.
for (const terminal of [false, true]) {
  test(`P02 Y12 host welcome retains terminal permission ${terminal}`, () => {
    const host = parseHostWelcome({ type: 'welcome', protocol: PROTOCOL_VERSION,
      host: { name: 'Desktop', platform: 'darwin', version: '0.1.16' }, terminal,
    }, { id: 'host', hostKey: 'fixture-key', name: 'Desktop', platform: 'darwin', version: '0.1.16', addresses: [] });
    assert.equal(host.terminal, terminal, 'The surfaces permission must survive the welcome boundary');
  });
}

for (const [code, expected] of [[USER_AUTH_SUCCESS, 'success'], [USER_AUTH_CANCELED, 'canceled'], [USER_AUTH_FAIL, 'failed']]) {
  test(`Y16 native authentication outcome ${expected} remains distinct`, () => {
    assert.equal(mapUserAuthResultCode(code), expected);
    assert.equal(shouldLockOnForeground(true, 1000, 301001, LOCK_TIMEOUT_5_MIN,
      { face: 'available', fingerprint: 'unsupported', pin: 'available' }), true);
  });
}
for (const [id, method, params, codes] of [
  ['P07', 'files.read', { projectPath: folder, path: 'README.md' }, ['not_found', 'forbidden', 'unavailable']],
  ['P12', 'sessions.taskOutput', { sessionId, taskId: 'task-1' }, ['not_found', 'unavailable']],
  ['P12', 'sessions.stopTask', { sessionId, taskId: 'task-1' }, ['forbidden']],
  ['P13', 'sessions.modelRequests', { sessionId }, ['unknown_method', 'internal']],
  ['P15', 'sessions.modelRequestRaw', { sessionId, raw: 'r1', full: true }, ['unavailable']],
  ['Y07', 'git.push', { projectPath: folder, remote: 'origin', branch: 'feature/parity' }, ['unavailable']],
  ['Y10', 'git.createPullRequest', { projectPath: folder, title: 'Fix', body: '', base: 'main', draft: false }, ['forbidden']],
  ['Y14', 'terminals.rename', { id: 'terminal-1', name: 'Build' }, ['unknown_method']],
  ['Y15', 'terminals.attach', { id: 'terminal-1' }, ['host_restarted', 'unavailable']],
  ['Y17', 'devices.environment', {}, ['unknown_method', 'forbidden', 'unavailable']],
  ['Y19', 'devices.setAppearance', { deviceId: 'android:emulator-5554', sessionId, appearance: 'dark' }, ['unavailable']],
  ['Y20', 'devices.ack', { deviceId: 'android:emulator-5554', sessionId, seq: 42 }, ['unavailable']],
  ['Y20', 'devices.input', { deviceId: 'android:emulator-5554', sessionId, input: { type: 'text', text: '你好' } }, ['unavailable']],
  ['Y21', 'devices.screenshot', { deviceId: 'android:emulator-5554', sessionId }, ['unavailable']],
]) {
  for (const code of codes) {
    test(`${id} transport ${method} rejects ${code} without publishing a successful receipt`, async t => {
      const f = workspace(t, { replies: { [method]: failure(code, 'Operation rejected') } });
      await assert.rejects(f.request(method, params), error => error.code === code && error.message === 'Operation rejected');
      assert.equal(f.calls.length, 1);
      assert.deepEqual(f.calls[0].params, params);
      assert.equal(f.events.length, 1);
      assert.equal(f.events[0].error.code, code);
      assert.equal(f.events[0].ack, undefined);
    });
  }
}

test('P13 overview parser retains token, cache, cost and request totals', () => {
  const result = parseModelRequestsOverview({ source: 'codex', requests: 3,
    tokens: { input: 100, cacheRead: 900, cacheWrite: 40, output: 30 }, costUsd: 0.12 });
  assert.equal(result.requests, 3);
  assert.deepEqual(result.tokens, { input: 100, cacheRead: 900, cacheWrite: 40, output: 30 });
  assert.equal(result.costUsd, 0.12);
});

test('P13 successful request listing survives an independently failed overview request', async t => {
  const page = { source: 'codex', turns: [{ id: 'turn-1', prompt: 'Fix', requests: [] }], before: null };
  const f = workspace(t, { replies: { 'sessions.modelRequests': page,
    'sessions.modelRequestsOverview': failure('internal', 'Overview failed') } });
  const [list, overview] = await Promise.allSettled([
    f.request('sessions.modelRequests', { sessionId }),
    f.request('sessions.modelRequestsOverview', { sessionId }),
  ]);
  assert.equal(list.status, 'fulfilled');
  assert.deepEqual(list.value, page);
  assert.equal(overview.status, 'rejected');
  assert.equal(overview.reason.code, 'internal');
});

test('P15 full raw read preserves multiline records without string truncation', async t => {
  const prompt = '你好\n'.repeat(4000);
  const f = workspace(t, { replies: { 'sessions.modelRequestRaw': { records: [{ prompt }], folded: false } } });
  const result = await f.request('sessions.modelRequestRaw', { sessionId, raw: 'request-7', full: true });
  assert.equal(result.folded, false);
  assert.equal(result.records[0].prompt, prompt);
  assert.equal(JSON.parse(JSON.stringify(result.records))[0].prompt, prompt);
});

test('Y15 concurrent attaches correlate out-of-order replies to their terminal requests', async t => {
  let finishFirst;
  const first = new Promise(resolve => { finishFirst = resolve; });
  const f = workspace(t, { replies: { 'terminals.attach': params =>
    params.id === 'first' ? first : { replay: 'second output' } } });
  const old = f.request('terminals.attach', { id: 'first' });
  const current = await f.request('terminals.attach', { id: 'second' });
  assert.equal(current.replay, 'second output');
  finishFirst({ replay: 'first output' });
  assert.equal((await old).replay, 'first output');
  assert.equal(current.replay, 'second output');
  assert.notEqual(f.calls[0].id, f.calls[1].id);
});

test('Y18 out-of-order device watches retain the requested running device and session identity', async t => {
  let finishOld;
  const delayed = new Promise(resolve => { finishOld = resolve; });
  const f = workspace(t, { replies: { 'devices.watch': params =>
    params.deviceId === 'android:old' ? delayed : { screen: { width: 400, height: 800 } } } });
  const old = f.request('devices.watch', { deviceId: 'android:old', sessionId });
  const current = await f.request('devices.watch', { deviceId: 'android:new', sessionId });
  assert.deepEqual(current.screen, { width: 400, height: 800 });
  finishOld({ screen: { width: 200, height: 300 } });
  assert.deepEqual((await old).screen, { width: 200, height: 300 });
  assert.deepEqual(current.screen, { width: 400, height: 800 });
  assert.deepEqual(f.calls.map(call => call.params), [
    { deviceId: 'android:old', sessionId }, { deviceId: 'android:new', sessionId },
  ]);
});

for (const shutdown of [false, true]) {
  test(`Y22 transport retains explicit shutdown=${shutdown}`, async t => {
    const f = workspace(t, { replies: { 'devices.close': null } });
    const params = { deviceId: 'android:emulator-5554', sessionId, shutdown };
    assert.equal(await f.request('devices.close', params), null);
    assert.deepEqual(f.calls[0].params, params);
    assert.equal(f.events[0].error, undefined);
  });
}

for (const reason of ['not_found', 'disabled', 'crashed', 'timeout', 'unavailable']) {
  test(`Y24 plugin ${reason} result stays associated with its plugin and link`, async t => {
    const f = workspace(t, { replies: { 'plugins.linkCard': { ok: false, error: { code: reason } } } });
    const params = { pluginId: 'tracker', link: 'issue', url: 'https://issues.example.test/42' };
    const result = await f.request('plugins.linkCard', params);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, reason);
    assert.deepEqual(f.calls[0].params, params);
    assert.equal(f.requests('plugins.linkCard').length, 1);
  });
}

for (const [code, outcome] of [[USER_AUTH_CANCELED, 'canceled'], [USER_AUTH_FAIL, 'failed'], [USER_AUTH_SUCCESS, 'success']]) {
  test(`Y16 available authentication controller observes native ${outcome}, keeps failures locked and permits retry`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
    const native = nativeBoundary();
    // This is the existing shared native authentication boundary. Terminal
    // content/input integration is asserted separately in the surfaces suite.
    const { securityLock } = native.load('state/SecurityLockStore.ets');
    securityLock.initialize({});
    const enabling = securityLock.setEnabled(true, 'Enable lock');
    native.completeAuth(USER_AUTH_SUCCESS);
    assert.equal(await enabling, 'success');
    securityLock.setTimeoutMs(LOCK_TIMEOUT_5_MIN);
    assert.equal(native.saved.get('lockEnabled'), true);
    securityLock.onBackground();
    t.mock.timers.tick(300_001);
    assert.equal(native.auth.length, 1);
    securityLock.onForeground();
    assert.equal(securityLock.snapshot().locked, true);
    const unlock = securityLock.unlock('Unlock the terminal');
    assert.equal(securityLock.snapshot().authenticating, true);
    assert.equal(native.auth.at(-1).widget.title, 'Unlock the terminal');
    native.completeAuth(code);
    assert.equal(await unlock, outcome);
    assert.equal(securityLock.snapshot().locked, outcome !== 'success');
    assert.equal(securityLock.snapshot().authenticating, false);
    assert.equal(native.auth.length, 2);
    if (outcome !== 'success') {
      const retry = securityLock.unlock('Unlock the terminal');
      native.completeAuth(USER_AUTH_SUCCESS);
      assert.equal(await retry, 'success');
      assert.equal(securityLock.snapshot().locked, false);
      assert.equal(native.auth.length, 3);
    }
  });
}
