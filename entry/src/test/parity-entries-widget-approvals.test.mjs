import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { USER_AUTH_SUCCESS, USER_AUTH_CANCELED } from '../main/ets/state/SecurityLockModel.ts';
import { fixture, rawSession, response, event, patch, deferred, settle, visible, absent } from './parity/entries-fixture.mjs';
import { nativeModules } from './parity/arkui.mjs';
import { widgetFixture } from './parity/entries-platform.mjs';
import { seedTask, taskSession } from './parity/entries-records.mjs';

const { keys } = JSON.parse(readFileSync(new URL('../../../kettu_kit/src/test/vectors/push-vectors.json', import.meta.url), 'utf8'));
const once = { id: 'allow-H2-once', name: 'Allow once', kind: 'allow_once' };
const always = { id: 'allow-H2-always', name: 'Always allow', kind: 'allow_always' };
const deny = { id: 'deny-H2-once', name: 'Deny', kind: 'reject_once' };
const denyAlways = { id: 'deny-H2-always', name: 'Always deny', kind: 'reject_always' };
const tool = (fields = {}, permission = {}) => ({ id: 'tool-request', kind: 'tool', toolKind: 'execute',
  title: 'Run pwd', rawInput: 'pwd', status: 'pending', at: 100,
  permission: { requestId: 'request-H2', options: [once, deny], ...permission }, ...fields });

// a1961418 AppGroupSync.Row.init/ fitsInlineApproval produce the actions from
// pending host entries. Never seed inlineNotice or an already-approved card model.
function requestData(t, { entry = tool(), session = {}, signed = true, task = false, otherFirst = false } = {}) {
  const now = Date.now();
  const waiting = { status: 'awaiting_permission', permissionCount: 1, attention: 'permission' };
  const snapshots = new Map([
    ['H', { session: rawSession({ ...waiting, title: 'Request on H', updatedAt: now + (otherFirst ? 1000 : -1000) }),
      entries: [tool({}, { requestId: 'request-H', options: [{ ...once, id: 'allow-H-once' }] })], seq: 0 }],
    ['H2', { session: rawSession({ ...waiting, title: 'Request on H2', updatedAt: now,
      ...(task ? taskSession() : {}), ...session }), entries: [entry], seq: 0 }],
  ]);
  const first = snapshots.get('H');
  const f = fixture(t, { session: first.session, entries: first.entries });
  f.addHost('H2');
  if (signed) f.store.savedHosts.set('H2', { id: 'H2', hostKey: keys.hostPublicKey, name: 'Desktop H2',
    platform: 'darwin', version: '0.1.13', route: 'direct', addresses: [] });
  for (const [hostId, snapshot] of snapshots) {
    const wire = f.clients.get(hostId).wire;
    f.store.receiveUpdate(hostId, response(wire, wire.listSessions(), [snapshot.session]));
    f.store.receiveUpdate(hostId, response(wire, wire.snapshotSession('S'), snapshot));
  }
  for (const method of ['sessions.open', 'sessions.snapshot']) f.replies.set(method, (_request, hostId) =>
    structuredClone(snapshots.get(hostId)));
  f.replies.set('sessions.list', (_request, hostId) => [structuredClone(snapshots.get(hostId).session)]);
  // HostClient.requests uses this existing RPC on newer hosts; older hosts read
  // sessions.snapshot. Both replies reflect the same host-owned pending entries.
  f.replies.set('sessions.requests', (_request, hostId) => {
    const snapshot = snapshots.get(hostId);
    const entries = snapshot.entries.filter(entry => entry.permission && !entry.permissionResult);
    return { entries: structuredClone(entries),
      askedAt: Object.fromEntries(entries.map(entry => [entry.id, snapshot.session.updatedAt])), suggestions: [] };
  });
  if (task) seedTask(f, 'H2');
  f.store.closeSession();
  f.store.selectedHostId = 'H';
  f.complete = (optionId, { deliver = true } = {}) => {
    const snapshot = snapshots.get('H2');
    const permissionResult = { optionId, kind: optionId.startsWith('deny') ? 'reject_once' : 'allow_once' };
    snapshot.entries[0] = { ...snapshot.entries[0], status: 'completed', permissionResult };
    snapshot.session = { ...snapshot.session, status: 'ready', permissionCount: 0, attention: null, updatedAt: now + 1 };
    const wire = f.clients.get('H2').wire;
    const patches = [{ op: 'entry.update', id: entry.id, changes: { status: 'completed', permissionResult } }];
    const seq = ++snapshot.seq;
    const publish = () => {
      f.store.receiveUpdate('H2', patch(wire, seq, patches));
      f.store.receiveUpdate('H2', event(wire, { type: 'session.summary', summary: snapshot.session }));
    };
    if (deliver) publish();
    return publish;
  };
  return f;
}

// Only native preferences, authentication and notifications are simulated. The
// real SecurityLockStore and SecuritySettings own their preferences and handlers.
function platform(t, f) {
  const prefs = new Map(), storage = new Map(), agents = new Map();
  const auth = { deviceLocked: false, result: USER_AUTH_SUCCESS, calls: [] };
  const published = [], canceled = [];
  const services = {
    preferences: { getPreferencesSync(_context, { name }) {
      if (!prefs.has(name)) prefs.set(name, new Map());
      const values = prefs.get(name);
      return { getSync: (key, fallback) => values.get(key) ?? fallback,
        putSync: (key, value) => values.set(key, value), flush: async () => {} };
    } },
    userAuth: {
      AuthTrustLevel: { ATL1: 1, ATL2: 2 }, UserAuthType: { PIN: 1, FACE: 2, FINGERPRINT: 4 },
      getAvailableStatus() {},
      getUserAuthInstance(params, widget) {
        let callback;
        return { on: (_event, listener) => { callback = listener; }, off() {},
          start() {
            auth.calls.push({ params, widget });
            const result = auth.result;
            queueMicrotask(() => {
              if (result === USER_AUTH_SUCCESS) auth.deviceLocked = false;
              callback.onResult({ result });
            });
          },
          cancel() { callback?.onResult({ result: USER_AUTH_CANCELED }); },
        };
      },
    },
    // Public asynchronous lock-state query; do not use the system-only isLocked.
    // https://developer.huawei.com/consumer/en/doc/harmonyos-references/js-apis-screen-lock/
    screenLock: { isScreenLocked(callback) {
      if (callback) { callback(null, auth.deviceLocked); return; }
      return Promise.resolve(auth.deviceLocked);
    } },
    cryptoFramework: { createRandom: () => ({ generateRandomSync: size => ({ data: new Uint8Array(size).fill(7) }) }) },
    hilog: { info() {}, warn() {}, error() {} },
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => 1000 },
    notificationManager: {
      ContentType: { NOTIFICATION_CONTENT_BASIC_TEXT: 0 },
      publish: async notice => { published.push(notice); },
      cancel: async (id, label) => { canceled.push({ id, label }); },
      getActiveNotifications: async () => published.filter(notice =>
        !canceled.some(item => item.id === notice.id && item.label === notice.label)),
    },
    wantAgent: {
      OperationType: { START_ABILITY: 1 }, WantAgentFlags: { CONSTANT_FLAG: 8, UPDATE_PRESENT_FLAG: 4 },
      getWantAgent: async info => {
        const handle = Object.freeze({});
        agents.set(handle, structuredClone(info));
        return handle;
      },
    },
  };
  const modules = nativeModules({ ...services,
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
  });
  services.securityLock = modules.load('state/SecurityLockStore.ets').securityLock;
  services.securityLock.initialize({});
  t.after(() => services.securityLock.cancelAuthentication());

  async function approvalLock(enabled) {
    const appLockEnabled = services.securityLock.snapshot().enabled;
    const ui = modules.render('SecuritySettings', 'pages/SecuritySettings.ets', {
      store: f.store, security: services.securityLock.snapshot(),
    });
    ui.instance.aboutToAppear();
    const label = ui.nodes().find(node => node.type === 'Text' &&
      /(?:require|authentication|biometric|face id).*allow.*request/i.test(String(node.args[0])));
    assert.ok(label, 'E09/E10 SecuritySettings exposes an independent authentication-before-allowing preference');
    let toggle;
    for (let parent = label.parent; parent && !toggle; parent = parent.parent) {
      toggle = ui.nodes().find(node => node.type === 'Toggle' && isWithin(node, parent));
    }
    assert.ok(toggle, 'approval preference has its own Toggle');
    await toggle.attrs.onChange(enabled);
    await settle();
    assert.equal(services.securityLock.snapshot().enabled, appLockEnabled, 'approval preference preserves the app-lock preference');
  }
  async function recover(card, message) {
    assert.equal(published.length, 1, 'one recovery notification is published for the failed widget answer');
    const notice = published[0];
    assert.equal(notice.content?.normal?.title, "Your answer wasn't sent");
    assert.equal(notice.content.normal.text, message);
    assert.equal(notice.actionButtons?.length ?? 0, 0, 'recovery notification has no approval actions');
    const registration = agents.get(notice.wantAgent);
    assert.ok(registration, 'recovery uses a production-registered WantAgent');
    assert.equal(registration.wants.length, 1);
    const want = registration.wants[0];
    assert.equal(want.abilityName, 'EntryAbility');
    await card.native.deliver(want, 'warm');
    await settle();
    assert.equal(card.native.root.instance.overlayRoute, 'session');
    assert.equal(f.store.activeSessionId, 'H2/S');
    assert.ok(f.store.activeThread.entries.some(entry => entry.permission?.requestId === 'request-H2'),
      'opening recovery displays the original pending request');
  }
  return { services, auth, published, canceled, approvalLock, recover };
}

function isWithin(node, parent) {
  for (let current = node.parent; current; current = current.parent) if (current === parent) return true;
  return false;
}

// a1961418 OverviewWidget:243 and SessionsWidget:618-699. Overview medium has
// one Allow button. Only large Overview and medium/large Sessions also draw Deny.
const layouts = [
  { name: 'Sessions', dimension: 3, allow: 'Allow once', deny: true },
  { name: 'Sessions', dimension: 4, allow: 'Allow once', deny: true },
  { name: 'Overview', dimension: 3, allow: 'Allow', deny: false },
  { name: 'Overview', dimension: 4, allow: 'Allow once', deny: true },
];

async function cardFor(t, f, layout, boundary = platform(t, f)) {
  const card = await widgetFixture(t, f, layout.name, layout.dimension, boundary.services);
  await card.chooseComputer('Desktop H2');
  return card;
}
function noActions(card) {
  for (const label of ['Allow', 'Allow once', 'Deny']) absent(card.ui, label);
}
function answered(f, optionId) {
  assert.deepEqual(f.rpc('permissions.respond').map(call => ({ hostId: call.hostId, params: call.params })),
    [{ hostId: 'H2', params: { sessionId: 'S', requestId: 'request-H2', optionId } }]);
  assert.equal(f.store.activeSessionId, null, 'inline answer leaves the conversation closed');
  assert.equal(f.store.threads['H/S'].entries[0].permission.resolvedOptionId, undefined,
    'the other computer with the same session ID keeps its request');
}

const eligible = [
  ['one-character command', tool({ rawInput: 'x' })],
  ['100-character command', tool({ rawInput: 'x'.repeat(100) })],
  ['100 Swift characters', tool({ rawInput: '🦊'.repeat(100) })],
  ['trimmed command', tool({ rawInput: '\n pwd \n' })],
  ['title fallback when raw input is absent', tool({ rawInput: undefined })],
  ['file edit', tool({ toolKind: 'edit', rawInput: 'long\nedit' })],
  ['file move', tool({ toolKind: 'move', rawInput: 'old\nnew' })],
];
const ineligible = [
  ['empty input does not fall back to title', tool({ rawInput: '' })],
  ['whitespace command', tool({ rawInput: ' \n ' })],
  ['multiline command', tool({ rawInput: 'pwd\nwhoami' })],
  ['101-character command', tool({ rawInput: 'x'.repeat(101) })],
  ...['delete', 'read', 'search', 'fetch', 'think', 'other'].map(toolKind => [toolKind, tool({ toolKind })]),
  ['question', tool({}, { questions: [{ question: 'Choose a branch', options: [{ label: 'Main' }], multiSelect: false }] })],
  ['no allowing choice', tool({}, { options: [deny] })],
];

for (const layout of layouts) {
  test(`E10 ${layout.name} ${layout.dimension} keeps inline buttons on the first visible waiting row only`, async t => {
    const f = requestData(t, { otherFirst: true }), boundary = platform(t, f);
    const card = await widgetFixture(t, f, layout.name, layout.dimension, boundary.services);
    await card.chooseComputer('All computers');
    visible(card.ui, 'Request on H');
    if (layout.name === 'Overview' && layout.dimension === 3) absent(card.ui, 'Request on H2');
    else {
      visible(card.ui, 'Request on H2');
      assert.ok(card.ui.texts().indexOf('Request on H') < card.ui.texts().indexOf('Request on H2'));
    }
    noActions(card);
    await card.chooseComputer('Desktop H2');
    visible(card.ui, layout.allow);
    assert.equal(f.rpc('permissions.respond').length, 0);
  });

  for (const [label, entry] of eligible) test(`E10 ${layout.name} ${layout.dimension} inline snapshot accepts ${label}`, async t => {
    const f = requestData(t, { entry });
    const card = await cardFor(t, f, layout);
    visible(card.ui, 'Request on H2');
    visible(card.ui, layout.allow);
    if (layout.deny) visible(card.ui, 'Deny');
    else absent(card.ui, 'Deny');
    absent(card.ui, layout.allow === 'Allow' ? 'Allow once' : 'Allow');
    assert.equal(f.rpc('permissions.respond').length, 0, 'building a card never answers the request');
  });

  for (const [label, entry] of ineligible) test(`E10 ${layout.name} ${layout.dimension} inline snapshot excludes ${label}`, async t => {
    const f = requestData(t, { entry });
    const card = await cardFor(t, f, layout);
    visible(card.ui, 'Request on H2');
    noActions(card);
    assert.ok(!JSON.stringify(card.data()).includes(once.id), 'snapshot producer omits the unsafe allowing option');
    await card.click('Request on H2');
    assert.equal(f.store.activeSessionId, 'H2/S', 'ineligible request remains reachable through its session row');
    assert.equal(f.rpc('permissions.respond').length, 0);
  });

  for (const [label, fields] of [
    ['unsigned source', { signed: false }],
    ['empty request identity', { entry: tool({}, { requestId: '' }) }],
    ['empty allowing identity', { entry: tool({}, { options: [{ ...once, id: '' }, deny] }) }],
    ['running session', { session: { status: 'running', permissionCount: 0, attention: null } }],
    ['task row', { task: true }],
  ]) test(`E10 ${layout.name} ${layout.dimension} inline actions exclude ${label}`, async t => {
    const f = requestData(t, fields);
    const card = await cardFor(t, f, layout);
    visible(card.ui, fields.task ? 'Review task' : 'Request on H2');
    noActions(card);
    assert.equal(f.rpc('permissions.respond').length, 0);
  });

  test(`E10 ${layout.name} ${layout.dimension} opening the eligible row never presses its sibling approval`, async t => {
    const f = requestData(t);
    const card = await cardFor(t, f, layout);
    visible(card.ui, layout.allow);
    await card.click('Request on H2');
    assert.equal(f.store.activeSessionId, 'H2/S');
    assert.equal(card.native.root.instance.overlayRoute, 'session');
    assert.equal(f.rpc('permissions.respond').length, 0);
  });

  for (const options of [[always, denyAlways, once, deny], [always, denyAlways], [once]]) {
    test(`E09/E10 ${layout.name} ${layout.dimension} inline option preference ${options.map(option => option.kind).join('/')}`, async t => {
      const f = requestData(t, { entry: tool({}, { options }) });
      const card = await cardFor(t, f, layout);
      if (layout.deny && options.some(option => option.kind.startsWith('reject'))) visible(card.ui, 'Deny');
      else absent(card.ui, 'Deny');
      await card.click(layout.allow);
      answered(f, options.includes(once) ? once.id : always.id);
    });
  }

  // RequestIntents.requiresAuthentication permits an already-authenticated device.
  // Positive deliveries start unlocked and impose no fresh-authentication count.
  const actions = [{ label: layout.allow, optionId: once.id, allow: true }];
  if (layout.deny) actions.push({ label: 'Deny', optionId: deny.id, allow: false });
  for (const action of actions) {
    for (const outcome of ['success', 'not_found', 'timeout', 'disconnected']) {
      test(`E09/E10 ${layout.name} ${layout.dimension} native ${action.label} ${outcome}`, async t => {
        const f = requestData(t), boundary = platform(t, f);
        const receipt = deferred();
        let publishCompletion;
        f.replies.set('permissions.respond', async () => {
          await receipt.promise;
          if (outcome === 'success' || outcome === 'not_found') {
            publishCompletion = f.complete(action.optionId, { deliver: false });
          }
          if (outcome !== 'success') throw new HostCallError(outcome, `Host replied ${outcome}`);
          return null;
        });
        const card = await cardFor(t, f, layout, boundary);
        const route = card.native.root.instance.overlayRoute;
        const delivery = card.click(action.label);
        await settle();
        // Capture after any optimistic rendering, while the receipt is held.
        const updates = card.updateCalls.length;
        receipt.resolve();
        await delivery;
        answered(f, action.optionId);
        assert.equal(card.native.root.instance.overlayRoute, route, 'native approval event has no session-navigation side effect');
        assert.ok(card.emitted.length > 0, 'a production control emitted a platform card action');
        if (outcome === 'success' || outcome === 'not_found') {
          assert.equal(boundary.published.length, 0, 'settled request needs no failure notification');
          assert.ok(card.updateCalls.length > updates, 'receipt refreshes the card before any host completion event is delivered');
          publishCompletion();
          await card.flush();
          noActions(card);
          publishCompletion();
          await card.refresh();
          noActions(card);
          answered(f, action.optionId);
        } else {
          visible(card.ui, action.label);
          await boundary.recover(card, "Desktop H2 didn't get your answer. Open the request to answer it.");
          assert.equal(f.rpc('permissions.respond').length, 1, 'opening recovery never retries or grants implicitly');
        }
      });
    }
  }

  test(`E09/E10 ${layout.name} ${layout.dimension} locked device cancels authentication then retries Allow`, async t => {
    const f = requestData(t), boundary = platform(t, f);
    const card = await cardFor(t, f, layout, boundary);
    boundary.auth.deviceLocked = true;
    boundary.auth.result = USER_AUTH_CANCELED;
    await card.click(layout.allow);
    assert.ok(boundary.auth.calls.length > 0, 'unsatisfied device gate asks the native authentication boundary');
    assert.equal(boundary.auth.deviceLocked, true);
    assert.equal(f.rpc('permissions.respond').length, 0, 'canceled authentication cannot send an answer');
    assert.equal(f.store.activeSessionId, null);
    visible(card.ui, layout.allow);
    boundary.auth.result = USER_AUTH_SUCCESS;
    await card.click(layout.allow);
    answered(f, once.id);
    assert.equal(boundary.auth.deviceLocked, false);
  });

  if (layout.deny) for (const options of [[denyAlways, always, deny, once], [denyAlways, once]]) {
    test(`E09/E10 ${layout.name} ${layout.dimension} locked Deny chooses ${options.includes(deny) ? 'reject_once' : 'reject_always'}`, async t => {
      const f = requestData(t, { entry: tool({}, { options }) });
      const boundary = platform(t, f), card = await cardFor(t, f, layout, boundary);
      boundary.auth.deviceLocked = true;
      boundary.auth.result = USER_AUTH_CANCELED;
      await card.click('Deny');
      assert.equal(boundary.auth.calls.length, 0, 'Deny has no system-authentication requirement');
      assert.equal(boundary.auth.deviceLocked, true);
      answered(f, options.includes(deny) ? deny.id : denyAlways.id);
    });
  }

  test(`E09/E10 ${layout.name} ${layout.dimension} explicit retry settles a failed widget answer and removes its recovery notice`, async t => {
    const f = requestData(t), boundary = platform(t, f);
    f.replies.set('permissions.respond', () => { throw new HostCallError('timeout', 'Host timed out'); });
    const card = await cardFor(t, f, layout, boundary);
    await card.click(layout.allow);
    answered(f, once.id);
    assert.equal(boundary.published.length, 1);
    const notice = boundary.published[0];
    visible(card.ui, layout.allow);
    const receipt = deferred();
    let publishCompletion;
    f.replies.set('permissions.respond', async () => {
      await receipt.promise;
      publishCompletion = f.complete(once.id, { deliver: false });
      return null;
    });
    const delivery = card.click(layout.allow);
    await settle();
    const updates = card.updateCalls.length;
    receipt.resolve();
    await delivery;
    const expected = { hostId: 'H2', params: { sessionId: 'S', requestId: 'request-H2', optionId: once.id } };
    assert.deepEqual(f.rpc('permissions.respond').map(call => ({ hostId: call.hostId, params: call.params })), [expected, expected]);
    assert.equal(f.store.activeSessionId, null);
    assert.ok(card.updateCalls.length > updates, 'retry receipt refreshes the card before the host completion event');
    assert.equal(boundary.published.length, 1);
    assert.ok(boundary.canceled.some(item => item.id === notice.id && item.label === notice.label),
      'successful retry clears the recovery notification for this request');
    publishCompletion();
    await card.flush();
    noActions(card);
  });

  test(`E09/E10 ${layout.name} ${layout.dimension} app lock alone preserves inline approval availability`, async t => {
    const f = requestData(t), boundary = platform(t, f);
    await boundary.services.securityLock.setEnabled(true, 'Enable app lock');
    boundary.services.securityLock.lockNow();
    const card = await cardFor(t, f, layout, boundary);
    visible(card.ui, layout.allow);
    assert.equal(f.rpc('permissions.respond').length, 0);
  });

  for (const appLocked of [false, true]) test(`E09/E10 ${layout.name} ${layout.dimension} approval preference gates snapshot independently appLocked=${appLocked}`, async t => {
    const f = requestData(t), boundary = platform(t, f);
    if (appLocked) {
      await boundary.services.securityLock.setEnabled(true, 'Enable app lock');
      boundary.services.securityLock.lockNow();
    }
    await boundary.approvalLock(true);
    const card = await cardFor(t, f, layout, boundary);
    visible(card.ui, 'Request on H2');
    noActions(card);
    assert.ok(!JSON.stringify(card.data()).includes(once.id), 'approval lock removes allowing data from the produced snapshot');
    assert.equal(f.rpc('permissions.respond').length, 0);
  });

  for (const action of actions) test(`E09/E10 ${layout.name} ${layout.dimension} stale ${action.label} rechecks approval preference`, async t => {
    const f = requestData(t), boundary = platform(t, f);
    const card = await cardFor(t, f, layout, boundary);
    const oldButton = card.ui.find(action.label);
    assert.ok(oldButton, 'capture the actual button before preferences change');
    await boundary.approvalLock(true);
    await card.click(oldButton);
    if (action.allow) {
      assert.equal(f.rpc('permissions.respond').length, 0);
      await boundary.recover(card, 'Open Kettu to allow this request.');
      assert.equal(f.rpc('permissions.respond').length, 0);
    } else answered(f, deny.id);
  });
}

test('E10 small Sessions card exposes its row without inline approval buttons', async t => {
  const f = requestData(t);
  const card = await cardFor(t, f, { name: 'Sessions', dimension: 2 });
  visible(card.ui, 'Request on H2');
  noActions(card);
  await card.click('Request on H2');
  assert.equal(f.store.activeSessionId, 'H2/S');
  assert.equal(f.rpc('permissions.respond').length, 0);
});

// These checks exercise setup and host-event helpers even while system cards are
// absent, so a red registration assertion cannot mask broken fixture plumbing.
test('widget approval host fixture isolates same-ID sessions and replays host completion patches', t => {
  const f = requestData(t);
  assert.equal(f.store.threads['H/S'].entries[0].permission.requestId, 'request-H');
  assert.equal(f.store.threads['H2/S'].entries[0].permission.requestId, 'request-H2');
  const publish = f.complete(once.id, { deliver: false });
  assert.equal(f.store.threads['H2/S'].entries[0].permission.resolvedOptionId, undefined,
    'completing the host snapshot alone delivers no event');
  assert.equal(f.store.sessions.find(session => session.id === 'H2/S').pendingRequestCount, 1);
  assert.deepEqual(f.replies.get('sessions.requests')({}, 'H2').entries, []);
  assert.equal(f.replies.get('sessions.snapshot')({}, 'H2').entries[0].permissionResult.optionId, once.id);
  publish();
  publish();
  assert.equal(f.store.threads['H2/S'].entries[0].permission.resolvedOptionId, once.id);
  assert.equal(f.store.threads['H/S'].entries[0].permission.resolvedOptionId, undefined);
  assert.equal(f.store.sessions.find(session => session.id === 'H2/S').pendingRequestCount, 0);
  assert.equal(f.store.sessions.find(session => session.id === 'H/S').pendingRequestCount, 1);
});

test('widget native fixture drives production app-lock preferences and authentication results', async t => {
  const boundary = platform(t, requestData(t));
  assert.equal(await boundary.services.securityLock.setEnabled(true, 'Enable app lock'), 'success');
  assert.equal(boundary.services.securityLock.snapshot().enabled, true);
  boundary.services.securityLock.lockNow();
  boundary.auth.deviceLocked = true;
  boundary.auth.result = USER_AUTH_CANCELED;
  assert.equal(await boundary.services.securityLock.unlock('Unlock'), 'canceled');
  assert.equal(boundary.services.securityLock.snapshot().locked, true);
  boundary.auth.result = USER_AUTH_SUCCESS;
  assert.equal(await boundary.services.securityLock.unlock('Unlock'), 'success');
  assert.equal(boundary.services.securityLock.snapshot().locked, false);
});
