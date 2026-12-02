import test from 'node:test';
import assert from 'node:assert/strict';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { fixture, deferred, settle } from './parity/entries-fixture.mjs';
import { paint } from './parity/transcript-fixture.mjs';

const plan = [
  { content: 'Inspect sources', status: 'completed' },
  { content: 'Implement change', status: 'in_progress' },
  { content: 'Verify result', status: 'pending' },
];

function runPage(t, { items = plan, status = 'running' } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const f = fixture(t, { session: { status }, thread: { plan: { items } } });
  assert.deepEqual(f.store.activeThread.plan, items.map(item => ({ title: item.content,
    status: item.status === 'completed' ? 'done' : item.status })));
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  // Native Scroller is an SDK boundary; preserve the real didScroll handler.
  Object.assign(ui.instance.scroller, { isAtEnd: () => false, currentOffset: () => ({ xOffset: 0, yOffset: 12 }) });
  return { ...f, ui };
}

function contains(ui, text) { return ui.texts().some(value => value.includes(text)); }

function assertClosedPlan(ui) {
  assert.equal(contains(ui, 'Inspect sources'), false, 'the outside interaction closes the expanded list');
  assert.ok(ui.find('Implement change'), 'the collapsed current step remains available');
}

function assertNoUnderlay(cancels, drags) {
  assert.equal(cancels, 0, 'outside tap must not stop the session');
  assert.equal(drags, 0, 'outside drag must not scroll the transcript');
}

function planRow(ui, title) {
  return ui.nodes().filter(node => node.type === 'Text' && node.args[0] === title).map(node => node.parent)
    .find(row => row.type === 'Row' && !row.children.some(child => child.type === 'Progress'));
}

function statusMark(ui, title, state) {
  const row = planRow(ui, title);
  assert.ok(row, `Expanded plan includes the list row for ${title}`);
  if (state === 'done') assert.ok(row.children.some(child => child.type === 'KettuIcon' && child.args[0].icon === 'check-circle'));
  else {
    const mark = row.children.find(child => child.type === 'Column');
    assert.ok(mark?.attrs.border, `${title} has a visible status mark`);
    assert.equal(mark.attrs.border.color, state === 'in_progress' ? ui.instance.palette.control : ui.instance.palette.lineStrong);
  }
}

for (const [name, items, status, label] of [
  ['empty', [], 'running', null],
  ['unfinished while idle', plan, 'ready', 'Implement change'],
  ['all done while running', [{ content: 'Finished', status: 'completed' }], 'running', 'Finished'],
  ['all done while idle', [{ content: 'Finished', status: 'completed' }], 'ready', null],
]) test(`R16 ${name} follows the actual session plan`, async t => {
  const { ui } = runPage(t, { items, status });
  if (!label) { assert.equal(ui.nodes().filter(node => node.type === 'Progress').length, 0); return; }
  assert.ok(ui.find(label));
  await ui.click(label);
  for (const item of items) statusMark(ui, item.content, item.status === 'completed' ? 'done' : item.status);
});

// A fixed native-layout sample places Stop near the bottom right and the scroll hit
// in the transcript, below the expanded plan. Physical layout remains a device check.
const detailBounds = { x: 0, y: 0, width: 390, height: 844 };
const outsidePoints = { tap: { x: 352, y: 760 }, drag: { x: 96, y: 480 } };
const descendants = node => [node, ...(node.children ?? []).flatMap(descendants)];

function length(value, available) {
  if (typeof value === 'number') return value;
  if (['fill', 'matchParent', 'MatchParent'].includes(value)) return available;
  if (typeof value !== 'string') return undefined;
  if (/^-?\d+(\.\d+)?%$/.test(value)) return Number.parseFloat(value) * available / 100;
  if (/^-?\d+(\.\d+)?(vp)?$/.test(value)) return Number.parseFloat(value);
  return undefined;
}

// Resolve the backdrop's declared bounds through its layout parents. Wrapper constraints
// can pass through, while an unsized empty clickable node has no inferred viewport coverage.
function backdropBounds(node, root) {
  const path = [];
  for (let current = node; current !== root; current = current.parent) {
    if (!current) return undefined;
    path.unshift(current);
  }
  let bounds = detailBounds;
  for (const current of path) {
    const attrs = current.attrs;
    const parent = current.parent;
    const wrapper = current !== node && (current.children?.length ?? 0) > 0;
    const weightedWidth = attrs.layoutWeight > 0 && parent.type === 'Row';
    const weightedHeight = attrs.layoutWeight > 0 && parent.type === 'Column';
    const width = Math.min(length(attrs.width ?? attrs.size?.width, bounds.width) ??
      (wrapper || weightedWidth ? bounds.width : 0),
    length(attrs.constraintSize?.maxWidth, bounds.width) ?? Infinity);
    const height = Math.min(length(attrs.height ?? attrs.size?.height, bounds.height) ??
      (wrapper || weightedHeight ? bounds.height : 0),
    length(attrs.constraintSize?.maxHeight, bounds.height) ?? Infinity);
    const align = attrs.align ?? (parent.type === 'Stack' ? parent.args?.[0]?.alignContent ?? 'Center' : 'TopStart');
    const alignX = /Start|Left/.test(align) ? 0 : /End|Right/.test(align) ? bounds.width - width : (bounds.width - width) / 2;
    const alignY = /Top/.test(align) ? 0 : /Bottom/.test(align) ? bounds.height - height : (bounds.height - height) / 2;
    bounds = {
      x: bounds.x + (length(attrs.position?.x, bounds.width) ?? alignX) + (length(attrs.offset?.x, bounds.width) ?? 0),
      y: bounds.y + (length(attrs.position?.y, bounds.height) ?? alignY) + (length(attrs.offset?.y, bounds.height) ?? 0),
      width, height,
    };
    if (!(width > 0 && height > 0)) return undefined;
  }
  return bounds;
}

function selectBackdrop(root, detail, point) {
  const nodes = root.children.slice(root.children.indexOf(detail) + 1).flatMap(descendants).reverse();
  for (const node of nodes) {
    if (descendants(node).some(child => child.type === 'Text')) continue;
    if (!(node.attrs.onTouch || node.attrs.onClick || node.attrs.gesture)) continue;
    const bounds = backdropBounds(node, root);
    if (bounds && point.x >= bounds.x && point.x < bounds.x + bounds.width &&
      point.y >= bounds.y && point.y < bounds.y + bounds.height) return { node, bounds };
  }
  return undefined;
}

// shortcut: native gesture recognition needs the device pass; this dispatches collected Stack hits.
async function hitOutside(ui, hit, underlay, kind, point = outsidePoints[kind]) {
  const overlay = hit?.node;
  const mode = overlay?.attrs.hitTestBehavior ?? 'Default';
  const overlayHit = overlay && mode !== 'None';
  const blocksSibling = overlayHit && mode !== 'Transparent';
  const local = { x: point.x - (hit?.bounds.x ?? 0), y: point.y - (hit?.bounds.y ?? 0) };
  if (overlayHit && overlay.attrs.onTouch) {
    const types = kind === 'tap' ? ['Down', 'Up'] : ['Down', 'Move', 'Up'];
    for (const type of types) {
      const dy = kind === 'drag' && type !== 'Down' ? 12 : 0;
      const touch = { id: 1, x: local.x, y: local.y + dy, windowX: point.x, windowY: point.y + dy,
        screenX: point.x, screenY: point.y + dy };
      overlay.attrs.onTouch({ type, stopPropagation() {}, touches: [touch], changedTouches: [touch] });
    }
  }
  if (overlayHit && kind === 'tap') overlay.attrs.onClick?.({ ...local, windowX: point.x, windowY: point.y,
    screenX: point.x, screenY: point.y });
  if (overlayHit && kind === 'drag') {
    const pan = ui.nodes().find(node => node.type === 'PanGesture' &&
      (node.parent === overlay || node.parent === overlay.parent));
    if (pan) {
      for (const action of ['onActionStart', 'onActionUpdate', 'onActionEnd']) {
        pan.attrs[action]?.({ offsetX: 0, offsetY: 12, fingerList: [{ localX: local.x, localY: local.y + 12,
          globalX: point.x, globalY: point.y + 12 }] });
      }
    }
  }
  // stopPropagation affects ancestors, while Transparent still hits lower Stack siblings.
  // The original hit targets own the whole gesture, even if its Down handler hides the layer.
  if (!blocksSibling) {
    if (kind === 'tap') await underlay.attrs.onClick({ ...point, windowX: point.x, windowY: point.y });
    else underlay.attrs.onDidScroll(0, 12, 'Scroll');
  }
  await ui.settle();
}

function outsideOverlay(ui, point) {
  const strip = ui.nodes().find(node => node.type === 'PlanStrip');
  assert.ok(strip, 'PlanStrip is reached from the session detail page');
  assert.ok(planRow(ui, 'Inspect sources'), 'the expanded plan displays its noncurrent steps');
  const rootStack = strip.parent?.parent;
  assert.equal(rootStack?.type, 'Stack');
  const detail = strip.parent;
  return selectBackdrop(rootStack, detail, point);
}

for (const kind of ['tap', 'drag']) test(`R16 outside ${kind} closes expanded plan without reaching its actionable underlay`, async t => {
  const f = runPage(t);
  const ui = f.ui;
  await ui.click('Implement change');
  for (const item of plan) statusMark(ui, item.content, item.status === 'completed' ? 'done' : item.status);
  const transcript = ui.nodes().find(node => node.type === 'Scroll' && node.attrs.id === 'transcript:H%2FS');
  assert.ok(transcript && typeof transcript.attrs.onDidScroll === 'function', 'the underlying transcript scroll is actionable');
  const underlay = kind === 'tap' ? ui.find('Stop') : transcript;
  assert.ok(underlay, 'the outside target is an actionable session control');
  let drags = 0;
  const scroll = transcript.attrs.onDidScroll;
  transcript.attrs.onDidScroll = (...args) => { drags++; return scroll(...args); };
  const overlay = outsideOverlay(ui, outsidePoints[kind]);
  assert.ok(overlay, 'the expanded plan must install an input-catching layer above the detail content');
  await hitOutside(ui, overlay, underlay, kind);
  assertNoUnderlay(f.rpc('sessions.cancel').length, drags);
  assertClosedPlan(ui);
});

test('R16 hit-test calibration reaches the real Stop and transcript scroll without a blocking overlay', async t => {
  const f = runPage(t);
  const transcript = f.ui.nodes().find(node => node.type === 'Scroll' && node.attrs.id === 'transcript:H%2FS');
  assert.ok(transcript && typeof transcript.attrs.onDidScroll === 'function');
  let drags = 0;
  const scroll = transcript.attrs.onDidScroll;
  transcript.attrs.onDidScroll = (...args) => { drags++; return scroll(...args); };
  await hitOutside(f.ui, undefined, transcript, 'drag');
  assert.equal(drags, 1);
  const stop = f.ui.find('Stop');
  assert.ok(stop, 'the session stop button is actionable');
  await hitOutside(f.ui, undefined, stop, 'tap');
  assert.deepEqual(f.rpc('sessions.cancel').map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
});

for (const kind of ['tap', 'drag']) test(`R16 native ${kind} calibration detects transparent fallthrough and missing closure`, async () => {
  for (const mode of ['Default', 'Block', 'Transparent', 'None']) {
    let open = true, cancels = 0, drags = 0;
    const underlay = { type: 'Column', children: [], attrs: { onDidScroll: () => { drags++; }, onClick: () => { cancels++; } } };
    const overlay = { type: 'Column', attrs: { width: '100%', height: '100%', hitTestBehavior: mode, gesture: true,
      onClick: () => { open = false; }, onTouch: event => event.stopPropagation() } };
    const pan = { type: 'PanGesture', parent: overlay, attrs: { onActionUpdate: () => { open = false; } } };
    overlay.children = [pan];
    const root = { type: 'Stack', args: [{ alignContent: 'TopStart' }], children: [underlay, overlay] };
    underlay.parent = root;
    overlay.parent = root;
    const ui = { nodes: () => [overlay, pan], settle: async () => {},
      texts: () => open ? ['Inspect sources', 'Implement change'] : ['Implement change'],
      find: text => text === 'Implement change' ? underlay : undefined };
    await hitOutside(ui, selectBackdrop(root, underlay, outsidePoints[kind]), underlay, kind);
    if (mode === 'Default' || mode === 'Block') {
      assertNoUnderlay(cancels, drags);
      assertClosedPlan(ui);
    } else {
      assert.throws(() => assertNoUnderlay(cancels, drags), assert.AssertionError);
      assert.equal(kind === 'tap' ? cancels : drags, 1);
    }
    open = true;
    assert.throws(() => assertClosedPlan(ui), assert.AssertionError, 'blocking input alone cannot satisfy dismissal');
  }
});

for (const kind of ['tap', 'drag']) test(`R16 ${kind} geometry calibration sends missed backdrops to the actionable underlay`, async () => {
  for (const [name, parentAttrs, attrs, covered] of [
    ['percentage fill', {}, { width: '100%', height: '100%' }, true],
    ['match parent', {}, { size: { width: 'matchParent', height: 'matchParent' } }, true],
    ['weighted parent layout', { width: '100%', height: '100%' }, { width: 'fill', layoutWeight: 1 }, true],
    ['fill with safe area', {}, { width: '100%', height: '100%', expandSafeArea: [] }, true],
    ['covering offset', {}, { width: '100%', height: '100%', offset: { x: 20, y: 40 } }, true],
    ['one pixel corner', {}, { width: 1, height: 1, position: { x: 0, y: 0 } }, false],
    ['narrow strip', {}, { width: 40, height: '100%' }, false],
    ['offscreen offset', {}, { width: '100%', height: '100%', offset: { x: 400 } }, false],
    ['offscreen position', {}, { width: '100%', height: '100%', position: { y: 900 } }, false],
    ['zero width', {}, { width: 0, height: '100%' }, false],
    ['zero height', {}, { width: '100%', height: 0 }, false],
    ['short constraint', {}, { width: '100%', height: '100%', constraintSize: { maxHeight: 36 } }, false],
    ['narrow layout parent', { width: 80, height: '100%' }, { width: '100%', height: '100%' }, false],
    ['short layout parent', { width: '100%', height: 80 }, { width: '100%', height: '100%' }, false],
    ['unsized clickable', {}, {}, false],
  ]) {
    const point = outsidePoints[kind];
    let cancels = 0, drags = 0;
    const delivered = [];
    const underlay = { type: 'Column', children: [], attrs: {
      onClick: event => { assert.deepEqual({ x: event.windowX, y: event.windowY }, point); cancels++; },
      onDidScroll: () => { drags++; },
    } };
    const overlay = { type: 'Column', attrs: { ...attrs, hitTestBehavior: 'Default', gesture: true,
      onTouch: event => { delivered.push(event.changedTouches[0]); },
      onClick: event => { delivered.push(event); },
    } };
    const pan = { type: 'PanGesture', parent: overlay, attrs: { onActionUpdate: event => {
      assert.equal(event.fingerList[0].globalX, point.x);
      assert.equal(event.fingerList[0].globalY, point.y + 12);
    } } };
    overlay.children = [pan];
    const parent = { type: 'Column', attrs: parentAttrs, children: [overlay] };
    overlay.parent = parent;
    const root = { type: 'Stack', args: [{ alignContent: 'TopStart' }], children: [underlay, parent] };
    underlay.parent = root;
    parent.parent = root;
    const ui = { nodes: () => descendants(root), settle: async () => {} };
    const hit = selectBackdrop(root, underlay, point);
    assert.equal(Boolean(hit), covered, name);
    await hitOutside(ui, hit, underlay, kind, point);
    assert.equal(kind === 'tap' ? cancels : drags, covered ? 0 : 1, name);
    if (covered) {
      assertNoUnderlay(cancels, drags);
      assert.equal(delivered[0].windowX, point.x, name);
      assert.equal(delivered[0].windowY, point.y, name);
      assert.equal(delivered[0].x, point.x - hit.bounds.x, name);
      assert.equal(delivered[0].y, point.y - hit.bounds.y, name);
    } else {
      assert.deepEqual(delivered, [], `${name} does not receive the outside hit`);
      assert.throws(() => assertNoUnderlay(cancels, drags), assert.AssertionError);
    }
  }
});

function platformMessages() {
  const messages = [];
  // Child components resolve their page's native UI context when presenting feedback.
  return { messages, capture(ui) {
    const previous = ui.instance.getUIContext();
    ui.instance.getUIContext = () => ({ ...previous,
      getPromptAction: () => ({ showToast: value => { messages.push(value); },
        showDialog: async value => { messages.push(value); return { index: 0 }; },
        openCustomDialog: async value => { messages.push(value); return 1; } }),
      showAlertDialog: value => { messages.push(value); },
    });
  } };
}

function wordsIn(value) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(wordsIn);
}

function feedback(ui, platform) { return [...ui.texts(), ...wordsIn(platform.messages)].join(' '); }
function assertWords(ui, platform, expected) {
  const actual = feedback(ui, platform).replace(/[’‘]/g, "'").toLowerCase();
  for (const word of expected) assert.ok(actual.includes(word.toLowerCase()), `${JSON.stringify(word)} absent from ${JSON.stringify(actual)}`);
}

function abortableReply(signal) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

for (const operation of ['open', 'write']) for (const [code, expected] of [
  ['offline', ["isn't connected"]], ['host_restarted', ['connection', 'dropped']],
  ['timeout', ["didn't answer in time"]], ['unknown_method', ['update']], ['busy', ['busy']],
  ['not_found', ['changed']], ['internal', ['Host supplied explanation']],
]) test(`R24 ${operation} error ${code} reports the fixed iOS meaning`, async t => {
  const f = runPage(t, { status: operation === 'write' ? 'failed' : 'ready' });
  const platform = platformMessages();
  platform.capture(f.ui);
  f.replies.set(operation === 'open' ? 'sessions.open' : 'sessions.retry', () => {
    throw new HostCallError(code, code === 'internal' ? 'Host supplied explanation' : '');
  });
  await f.ui.click('More');
  await f.ui.click(operation === 'open' ? 'Reload' : 'Retry turn');
  await f.ui.settle();
  assert.deepEqual(f.rpc(operation === 'open' ? 'sessions.open' : 'sessions.retry').map(call =>
    [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
  assertWords(f.ui, platform, expected);
});

for (const remains of [true, false]) for (const result of ['accepted', 'host error', 'host cancelled']) {
  test(`R24 deferred ${result} with origin ${remains ? 'mounted' : 'disposed'} and a second page alive`, async t => {
    const f = runPage(t);
    const platform = platformMessages();
    platform.capture(f.ui);
    const pending = deferred();
    t.after(() => pending.resolve(null));
    f.replies.set('sessions.cancel', () => pending.promise);
    await f.ui.click('Stop');
    assert.deepEqual(f.rpc('sessions.cancel').map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
    assert.equal(feedback(f.ui, platform).includes('Host refused the stop'), false);
    let secondId = f.id;
    if (!remains) {
      f.addHost('H2');
      secondId = 'H2/S';
      await f.store.openSession(secondId);
    }
    const second = paint(t, 'SessionDetailPage', { store: f.store, sessionId: secondId });
    platform.capture(second);
    if (!remains) {
      const disappeared = t.mock.method(f.ui.instance, 'aboutToDisappear');
      f.ui.instance.onBack = () => f.ui.unmount();
      await f.ui.click('Back');
      assert.equal(disappeared.mock.callCount(), 1, 'the originating page really leaves its lifecycle');
    }
    const before = feedback(second, platform);
    const message = result === 'host error' ? 'Host refused the stop' : 'Host cancelled the request';
    if (result === 'accepted') pending.resolve(null);
    else pending.reject(new HostCallError(result === 'host error' ? 'internal' : 'cancelled', message));
    await settle();
    await second.settle();
    if (remains) await f.ui.settle();
    // FailureWords keeps host refusals, including a remote cancelled code. A disposed
    // page's action must not present its failure in a different session with the same raw ID.
    if (result !== 'accepted' && remains) assertWords(f.ui, platform, [message]);
    else {
      assert.equal(feedback(second, platform), before, 'the surviving page keeps its own visible state');
      assert.deepEqual(platform.messages, [], 'no stale platform dialog or toast follows a disposed/cancelled request');
    }
    assert.ok(second.find('Search repair'), 'the other detail page remains visible');
    if (!remains) {
      assert.ok(second.find('Desktop H2'));
      assert.equal(f.store.activeSessionId, secondId);
      f.replies.set('sessions.cancel', () => null);
      await second.click('Stop');
      await second.settle();
      assert.deepEqual(f.rpc('sessions.cancel').map(call => [call.hostId, call.params]), [
        ['H', { sessionId: 'S' }], ['H2', { sessionId: 'S' }],
      ]);
      assert.equal(feedback(second, platform), before, 'the surviving page stays usable after its own successful Stop');
    }
  });
}

for (const survivor of ['same session', 'other host']) {
  test(`R24 local abort after unmount leaves ${survivor} and same-session reopen free of stale feedback`, async t => {
    const f = runPage(t);
    const platform = platformMessages();
    platform.capture(f.ui);
    await f.ui.settle();
    const originBefore = feedback(f.ui, platform);
    const controller = new AbortController();
    t.after(() => controller.abort());
    // The AbortSignal supplies the local transport operation's rejection.
    f.replies.set('sessions.cancel', () => abortableReply(controller.signal));
    await f.ui.click('Stop');
    assert.deepEqual(f.rpc('sessions.cancel').map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
    let secondId = f.id;
    if (survivor === 'other host') {
      f.addHost('H2');
      secondId = 'H2/S';
      await f.store.openSession(secondId);
    }
    const second = paint(t, 'SessionDetailPage', { store: f.store, sessionId: secondId });
    platform.capture(second);
    const disappeared = t.mock.method(f.ui.instance, 'aboutToDisappear');
    f.ui.instance.onBack = () => f.ui.unmount();
    await f.ui.click('Back');
    assert.equal(disappeared.mock.callCount(), 1);
    const before = feedback(second, platform);
    assert.equal(controller.signal.aborted, false, 'the operation is still pending until local cancellation');
    controller.abort();
    assert.equal(controller.signal.reason.name, 'AbortError', 'the rejection comes from the local abort signal');
    await settle();
    await second.settle();
    assert.equal(feedback(second, platform), before, 'local cancellation cannot publish a late error into another mounted page');
    assert.deepEqual(platform.messages, [], 'local cancellation cannot show a native dialog or toast after disposal');

    await f.store.openSession(f.id);
    const reopened = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
    platform.capture(reopened);
    await reopened.settle();
    assert.equal(feedback(reopened, platform), originBefore,
      'reopening the originating session cannot revive a cancelled-operation error');
    assert.deepEqual(platform.messages, []);
    f.replies.set('sessions.cancel', () => null);
    await reopened.click('Stop');
    await reopened.settle();
    assert.deepEqual(f.rpc('sessions.cancel').map(call => [call.hostId, call.params]), [
      ['H', { sessionId: 'S' }], ['H', { sessionId: 'S' }],
    ]);
    assert.equal(feedback(reopened, platform), originBefore);
  });
}

test('R24 local abort calibration rejects the pending operation with its actual signal reason', async () => {
  const controller = new AbortController();
  const pending = abortableReply(controller.signal);
  const cancelled = assert.rejects(pending, error => error === controller.signal.reason && error.name === 'AbortError');
  controller.abort();
  await cancelled;
});

test('R24 feedback capture sees platform dialog and toast text alongside split UI text', async t => {
  const f = runPage(t);
  const platform = platformMessages();
  platform.capture(f.ui);
  f.ui.instance.getUIContext().getPromptAction().showToast({ message: 'toast detail' });
  f.ui.instance.getUIContext().showAlertDialog({ title: 'Failed', message: 'dialog detail' });
  assertWords(f.ui, platform, ['Search repair', 'toast detail', 'dialog detail']);
  assert.throws(() => assertWords(f.ui, platform, ['an error that was not displayed']), assert.AssertionError);
  const iosCopies = [
    ["Desktop H isn't connected. Try again once it's back.", ["isn't connected"]],
    ['The connection to Desktop H dropped. Try again once it is back.', ['connection', 'dropped']],
    ["Desktop H didn't answer in time. Try again in a moment.", ["didn't answer in time"]],
  ];
  for (const [copy, expected] of iosCopies) {
    assertWords({ texts: () => copy.split(' ') }, { messages: [] }, expected);
  }
});
