import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { emptySecuritySnapshot } from '../main/ets/state/SecurityLockModel.ts';
import { fixture, screen, visible, settle, kit } from './parity/entries-fixture.mjs';
import { abilityFixture, visibleUsageHost } from './parity/entries-ability.mjs';
import { arkModule } from './parity/arkui.mjs';

const { keys } = JSON.parse(readFileSync(new URL('../../../kettu_kit/src/test/vectors/push-vectors.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('../main/module.json5', import.meta.url), 'utf8')).module;

// Capture production OS registrations, then deliver encrypted/signed push bytes
// to the registered callback. Button delivery replays ONLY the Want stored by
// getWantAgent, with immutable parameters. No test dispatcher interprets notices
// or authorizes actions. The production receiver/registration is currently absent.
// The transport adapter uses PushPayload BACKGROUND.data's extraData envelope.
// https://developer.huawei.com/consumer/en/doc/harmonyos-references/push-pushservice/
// https://developer.huawei.com/consumer/en/doc/harmonyos-references/push-pushcommon/
async function delivery(t, { visibleHost = true } = {}) {
  const f = fixture(t);
  if (visibleHost) {
    f.addHost('H2');
    f.store.savedHosts.set('H2', { id: 'H2', hostKey: keys.hostPublicKey, name: 'Desktop H2',
      platform: 'darwin', version: '0.1.13', route: 'direct', addresses: [] });
  }
  f.store.closeSession(); f.store.selectedHostId = 'H';
  const lock = { ...emptySecuritySnapshot(), loaded: true };
  const published = [], canceled = [], receivers = [], agents = new Map();
  const device = await kit.currentCryptoPrimitives().importX25519KeyPair(kit.decodeBase64Url(keys.devicePrivateKey));
  const { deviceKey } = arkModule('state/DeviceKey.ets', { asset: {
    Tag: { ALIAS: 'alias', SECRET: 'secret', RETURN_TYPE: 'returnType' }, ReturnType: { ALL: 'all' },
    query: async () => [new Map([['secret', device.privateKey]])],
  } });
  const services = {
    deviceKey,
    pushService: { receiveMessage: (type, ability, callback) => receivers.push({ type, ability, callback }) },
    notificationManager: {
      getActiveNotifications: async () => published.filter(item => !canceled.some(c => c.id === item.id && c.label === item.label)),
      cancel: async (id, label) => { canceled.push({ id, label }); },
      publish: async request => { published.push(request); },
      ContentType: { NOTIFICATION_CONTENT_BASIC_TEXT: 0 },
    },
    wantAgent: {
      OperationType: { START_ABILITY: 1 }, WantAgentFlags: { CONSTANT_FLAG: 8, UPDATE_PRESENT_FLAG: 4 },
      getWantAgent: async info => {
        const handle = Object.freeze({});
        agents.set(handle, structuredClone(info));
        return handle;
      },
    },
    securityLock: { initialize() {}, onForeground() {}, onBackground() {}, snapshot: () => ({ ...lock }) },
  };
  const native = await abilityFixture(t, f.store, services);
  await native.deliver({}, 'cold');

  async function receive(body, integrity = 'valid', activity = false) {
    const sealed = await kit.sealPushBytes(kit.utf8Encode(JSON.stringify(body)), device.publicKey, kit.decodeBase64Url(keys.hostSeed));
    if (integrity === 'altered') sealed[sealed.length - 1] ^= 1;
    let push = { type: 'background', sealed: kit.encodeBase64Url(sealed) };
    if (activity) {
      const attributes = await kit.sealPushBytes(kit.utf8Encode(JSON.stringify({ v: 1, kind: 'activity', host: body.host,
        hostName: body.hostName, at: body.at, tag: body.tag })), device.publicKey, kit.decodeBase64Url(keys.hostSeed));
      push = { type: 'liveactivity', event: 'start', sealed: push.sealed, attributes: kit.encodeBase64Url(attributes) };
    }
    const receiver = receivers.find(item => item.type === 'BACKGROUND');
    assert.ok(receiver, 'production registers signed-push delivery through pushService.receiveMessage');
    assert.equal(typeof receiver.callback, 'function');
    // GatewayBackgroundPush already defines { type, sealed }. Only the OS
    // envelope around that existing wire payload belongs to this test adapter.
    await receiver.callback({ type: 'BACKGROUND', data: JSON.stringify({
      data: JSON.stringify(push), header: { token: 'test-device' },
    }) });
    await settle();
  }

  async function fire(handle, temperature) {
    const registration = agents.get(handle);
    assert.ok(registration, 'the button uses a production-registered WantAgent');
    assert.ok(registration.wantAgentFlags?.includes(services.wantAgent.WantAgentFlags.CONSTANT_FLAG), 'button Want parameters are immutable');
    const [want] = registration.wants;
    assert.ok(want, 'registered button has its own Want');
    const target = [...manifest.abilities, ...(manifest.extensionAbilities ?? [])].find(item => item.name === want.abilityName);
    assert.ok(target, 'button targets an ability declared in the manifest');
    if (target.name === 'EntryAbility') {
      // Replay the production-owned immutable Want without specifying its
      // private capability schema. Ordinary external launches are tested below.
      await native.deliver(structuredClone(want), temperature);
    } else {
      assert.equal(target.exported, false, 'notification-only action receiver is private');
      const exports = arkModule(target.srcEntry.replace('./ets/', ''), services);
      const Receiver = Object.values(exports).find(value => typeof value === 'function' && value.prototype?.onCreate);
      assert.equal(typeof Receiver, 'function', 'registered receiver implements ability lifecycle');
      const instance = new Receiver(); instance.context = native.ability.context;
      t.after(() => instance.onDestroy?.());
      instance.onCreate(structuredClone(want), {});
      await settle();
    }
  }

  async function publish(body, integrity, activity) {
    const before = published.length;
    await receive(body, integrity, activity);
    assert.equal(published.length, before + 1, 'verified notification is published once');
    return published.at(-1);
  }
  async function button(notification, title, temperature) {
    const action = notification.actionButtons?.find(item => item.title === title);
    assert.ok(action, `registered notification button ${title}`);
    await fire(action.wantAgent, temperature);
  }
  return { ...f, native, lock, published, canceled, receive, publish, button, fire };
}

function content(fields = {}) {
  return { v: 1, host: keys.hostId, hostName: 'Desktop H2', at: Date.now(), tag: 'request-H2-S',
    title: 'Request on H2', body: 'Review this request', kind: 'permission', sessionId: 'S', requestId: 'request-H2',
    actions: { allow: { optionId: 'allow-once', label: 'Allow once' }, deny: { optionId: 'deny-once', label: 'Deny' } }, ...fields };
}

const destinations = [
  { kind: 'turn-ended', sessionId: 'S', route: 'session' },
  { kind: 'routine-ended', sessionId: 'S', route: 'session' },
  { kind: 'routine-paused', agentId: 'codex', route: 'routines' },
  { kind: 'device-request', requestId: 17 },
  { kind: 'device-joined', deviceId: 'device-2', route: 'hosts' },
  { kind: 'plan-limit', agentId: 'codex', limitLevel: 'reached', route: 'usage' },
];
for (const temperature of ['cold', 'warm']) for (const target of destinations) {
  test(`E08 ${temperature} registered notification opens ${target.kind}`, async t => {
    const f = await delivery(t);
    f.replies.set('routines.list', () => ({ routines: [], problem: null }));
    f.replies.set('remote.pendingDiscovery', () => ({ requestId: 17, request: { state: 'confirm',
      device: { name: 'Tablet request', platform: 'harmonyos', version: '0.1.13' }, code: '123456',
      startedAt: Date.now(), expiresAt: Date.now() + 60000, deviceConfirmed: true } }));
    const { route, ...fields } = target;
    const notification = await f.publish({ v: 1, host: keys.hostId, hostName: 'Desktop H2', at: Date.now(),
      tag: target.kind, title: 'Desktop update', body: 'Open the source', ...fields });
    await f.fire(notification.wantAgent, temperature);
    if (target.kind === 'device-request') {
      const ui = await screen(t, 'Index', {}, { view: f.native.root.instance }); visible(ui, 'Tablet request');
    } else if (route === 'usage') assert.equal(visibleUsageHost(f.native.root.instance), 'H2');
    else assert.equal(f.native.root.instance.overlayRoute, route);
    if (target.sessionId) {
      assert.equal(f.store.activeSessionId, 'H2/S');
      assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H2', 'S']]);
    } else {
      assert.equal(f.store.activeSessionId, null);
      assert.equal(f.store.selectedHostId, 'H2');
    }
  });
}
for (const integrity of ['altered', 'invisible signing host']) test(`E08 registered receiver rejects ${integrity}`, async t => {
  const f = await delivery(t, { visibleHost: integrity !== 'invisible signing host' });
  await f.receive(content(), integrity);
  assert.equal(f.published.length, 0); assert.equal(f.calls.length, 0);
  assert.equal(f.store.activeSessionId, null);
});

const answers = [
  { title: 'Allow once', params: { optionId: 'allow-once' } },
  { title: 'Deny', params: { optionId: 'deny-once' } },
  { title: 'Choose 2', params: { answers: [{ question: 0, choices: [1] }] }, fields: { actions: undefined,
    quickOptions: { target: 'question', total: 2, questionCount: 1, multiSelect: false,
      items: [{ id: '0', label: 'First' }, { id: '1', label: 'Second' }] } } },
];

function answered(f, answer) {
  assert.deepEqual(f.rpc('permissions.respond').map(call => ({ host: call.hostId, params: call.params })),
    [{ host: 'H2', params: { sessionId: 'S', requestId: 'request-H2', ...answer.params } }], 'button preserves signing host and request identity');
}

async function recovery(f, body) {
  assert.equal(f.published.length, 2, 'failure adds one recovery notification');
  const notification = f.published.at(-1);
  assert.equal(notification.content?.normal?.title, "Your answer wasn't sent");
  if (body) assert.equal(notification.content.normal.text, body);
  assert.equal(notification.actionButtons?.length ?? 0, 0, 'recovery offers opening the original request');
  await f.fire(notification.wantAgent, 'warm');
  assert.equal(f.store.activeSessionId, 'H2/S');
  assert.equal(f.native.root.instance.overlayRoute, 'session');
}

for (const temperature of ['cold', 'warm']) for (const answer of answers) {
  for (const outcome of ['success', 'not_found', 'timeout']) test(`E09 ${temperature} registered ${answer.title} ${outcome}`, async t => {
    const f = await delivery(t);
    f.replies.set('permissions.respond', () => {
      if (outcome !== 'success') throw new HostCallError(outcome, `Host answered ${outcome}`);
      return null;
    });
    const notification = await f.publish(content(answer.fields));
    await f.button(notification, answer.title, temperature); answered(f, answer);
    if (outcome === 'timeout') await recovery(f);
    else {
      assert.deepEqual(f.canceled, [{ id: notification.id, label: notification.label }]);
      assert.equal(f.published.length, 1, 'settled or expired answer needs no failure notice');
      assert.equal(f.store.activeSessionId, null);
    }
  });
}
for (const temperature of ['cold', 'warm']) for (const locked of [false, true]) for (const answer of answers) {
  test(`E09 ${temperature} registered stale ${answer.title} approval lock enabled locked=${locked}`, async t => {
    const f = await delivery(t);
    const notification = await f.publish(content(answer.fields));
    // The handle was created before lock preferences changed.
    f.lock.enabled = true; f.lock.locked = locked;
    await f.button(notification, answer.title, temperature);
    if (answer.title === 'Allow once') {
      assert.equal(f.rpc('permissions.respond').length, 0);
      await recovery(f, 'Open Kettu to allow this request.');
      assert.equal(f.rpc('permissions.respond').length, 0, 'opening recovery cannot grant permission');
    } else {
      answered(f, answer);
      assert.deepEqual(f.canceled, [{ id: notification.id, label: notification.label }]);
    }
  });
}
for (const temperature of ['cold', 'warm']) for (const alreadyMuted of [false, true]) {
  test(`E09 ${temperature} registered mute preserves other sessions already muted=${alreadyMuted}`, async t => {
    const f = await delivery(t);
    const state = { choices: { permission: true, turnEnded: true, error: true,
      muted: alreadyMuted ? ['other-session', 'S'] : ['other-session'] },
    target: { apns: false, activityStart: false, activityUpdate: false }, signedIn: true,
    host: { id: keys.hostId, key: keys.hostPublicKey } };
    f.replies.set('notifications.get', () => state);
    f.replies.set('notifications.set', request => ({ ...state, choices: { ...state.choices, ...request.params.choices } }));
    const notification = await f.publish(content({ kind: 'turn-ended', actions: undefined }));
    await f.button(notification, 'Mute session', temperature);
    assert.deepEqual(f.rpc('notifications.get').map(call => call.hostId), ['H2']);
    assert.deepEqual(f.rpc('notifications.set').map(call => ({ host: call.hostId, params: call.params })),
      [{ host: 'H2', params: { choices: { muted: ['other-session', 'S'] } } }]);
    assert.deepEqual(f.canceled, [{ id: notification.id, label: notification.label }]);
    assert.equal(f.rpc('permissions.respond').length, 0);
  });
}
for (const temperature of ['cold', 'warm']) test(`E09 ${temperature} registered close cancels and suppresses the same terminal state`, async t => {
  const f = await delivery(t);
  const ended = content({ kind: 'turn-ended', actions: undefined, tag: 'activity-H2-S' });
  const activity = await f.publish(ended, 'valid', true);
  await f.button(activity, 'Close', temperature);
  assert.deepEqual(f.canceled, [{ id: activity.id, label: activity.label }]);
  await f.receive(ended, 'valid', true);
  assert.equal(f.published.length, 1, 'same dismissed terminal state stays suppressed');
  assert.equal(f.calls.length, 0); assert.equal(f.store.activeSessionId, null);
});

// Ordinary external entry points have no private notification receipt to send.
for (const temperature of ['cold', 'warm']) for (const [source, want] of [
  ['launcher', {}],
  ['session URI', { action: 'ohos.want.action.viewData', uri: 'kettu://session?host=H2&id=S' }],
  ['usage URI', { action: 'ohos.want.action.viewData', uri: 'kettu://usage?host=H2' }],
]) {
  test(`E09 ${temperature} ordinary ${source} sends no private notification receipt`, async t => {
    const f = await delivery(t);
    await f.native.deliver(want, temperature);
    assert.equal(f.rpc('permissions.respond').length, 0);
    assert.equal(f.rpc('notifications.set').length, 0);
  });
}
