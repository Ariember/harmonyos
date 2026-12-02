import test from 'node:test';
import assert from 'node:assert/strict';
import { composer, page, context, render, editor, input, key, tick } from './parity/composer-ui-fixture.mjs';
import { setup, storageFixture, readyTile } from './parity/composer-fixture.mjs';
import { arkModule } from './parity/arkui.mjs';

const T = 1800000000000;
const modelConfig = [{ id: 'model', name: 'Model', category: 'model', type: 'select', value: 'm1',
  choices: Array.from({ length: 7 }, (_, i) => ({ value: 'm' + (i + 1), name: 'Model ' + (i + 1),
    ...(i === 0 ? { description: 'Sonnet 4' } : {}) })) }];

for (const text of ['', ' ', '你好']) for (const running of [false, true]) {
  for (const failed of [false, true]) for (const dismissed of [false, true]) {
    test(`C-K02 expired popup draft=${JSON.stringify(text)}, running=${running}, failure=${failed}, dismissed=${dismissed}`, async t => {
      t.mock.timers.enable({ apis: ['Date'], now: T });
      const f = page(t, { text: dismissed ? '你好' : text, status: dismissed ? 'ready' : running ? 'running' : 'ready',
        session: { usage: { used: 100, size: 1000, cache: { lastRequestAt: T - 300000, ttl: 300000 } } } });
      if (dismissed) {
        assert.ok(f.ui.find('Prompt cache expired'));
        await f.ui.click('Close');
        f.store.setDraft(f.id, text);
        f.patch({ status: running ? 'running' : 'ready' });
      }
      if (failed) f.store.issue(f.id, 'send');
      f.ui.refresh();
      assert.equal(Boolean(f.ui.find('Prompt cache expired')), text.length > 0 && !running && !failed && !dismissed);
      assert.equal(f.calls.length, 0);
    });
  }
}

test('C-K03 estimated expiry is visible in information and suppresses the input popup', t => {
  t.mock.timers.enable({ apis: ['Date'], now: T });
  const f = composer(t, { session: { agentId: 'opencode', model: 'anthropic/claude-sonnet-4',
    usage: { used: 100, size: 1000, cache: { lastRequestAt: T - 300000 } } } });
  assert.equal(f.ui.find('Prompt cache expired'), undefined);
  const info = render('ContextSheet', { store: f.store, sessionId: f.id });
  assert.ok(info.texts().includes('Probably expired'));
});

test('C-K06 dismiss survives typing and resets only when cache data changes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T });
  const f = composer(t, { session: { usage: { used: 100, size: 1000,
    cache: { lastRequestAt: T - 300000, ttl: 300000 } } } });
  assert.ok(f.ui.find('Prompt cache expired'));
  await f.ui.click('Close');
  input(f.ui, '更多文字');
  assert.equal(f.ui.find('Prompt cache expired'), undefined);
  f.patch({ usage: { used: 101, size: 1000, cache: { lastRequestAt: T - 300001, ttl: 300000 } } });
  f.ui.instance.thread = f.store.activeThread;
  f.ui.refresh();
  assert.ok(f.ui.find('Prompt cache expired'));
});

for (const summarize of [false, true]) for (const fails of [false, true]) {
  test(`C-L05 switch agent summarize=${summarize}, fails=${fails}`, async t => {
    const f = page(t, { session: { config: modelConfig } });
    f.respond = request => request.method === 'agents.list'
      ? [{ id: 'codex', name: 'Codex', available: true }, { id: 'claude', name: 'Claude', available: true }] : null;
    await f.ui.click('Model');
    await f.ui.click('Switch agent');
    await f.ui.click('Claude');
    const toggle = f.ui.nodes().find(node => node.type === 'Toggle');
    assert.ok(toggle, 'Pending agent switch exposes Summarize first');
    toggle.attrs.onChange(summarize);
    if (fails) f.fail = () => Error('switch refused');
    await f.ui.click('Send');
    await tick();
    assert.equal(f.calls.at(-1).method, 'sessions.switchAgent');
    assert.equal(f.calls.at(-1).params.agentId, 'claude');
    assert.equal(f.calls.at(-1).params.summarize ?? false, summarize);
    assert.equal(f.store.activeDraft.text, fails ? ' 你好 ' : '');
    if (fails) assert.ok(f.ui.find('Claude'));
  });
}

for (const idleOnly of [false, true]) for (const running of [false, true]) for (const category of ['mode', 'model']) {
  test(`C-L06 visible ${category} menu locks idleOnly=${idleOnly}, running=${running}`, async t => {
    const choices = [{ value: 'A', name: 'Choice A' }, { value: 'B', name: 'Choice B' }];
    const f = page(t, { status: running ? 'running' : 'ready', session: { config: [
      { id: category, name: category, category, value: 'A', type: 'select', idleOnly, choices },
    ] } });
    await f.ui.click(category === 'model' ? 'Model' : 'Permission mode');
    const node = f.ui.find('Choice B');
    assert.ok(node);
    let current = node;
    while (current && !current.attrs?.onClick) current = current.parent;
    assert.ok(current);
    if (idleOnly && running) assert.ok(current.attrs.enabled === false || current.attrs.opacity < 1,
      'Idle-only choices must visibly communicate their locked state');
  });
}

for (const result of ['success', 'cancel']) {
  test(`C-L07 full access waits for local authentication, result=${result}`, async t => {
    const f = setup(t);
    const settings = render('SettingsPage', { store: f.store, hosts: f.store.hosts });
    await settings.click('Security');
    await settings.click('Require it to choose Full access');
    const authentication = Promise.withResolvers();
    const security = arkModule('state/SecurityLockStore.ets').securityLock;
    const authenticate = t.mock.method(security, 'authenticate', () => authentication.promise);
    const option = { id: 'mode', category: 'mode', value: 'ask', choices: [
      { value: 'ask', name: 'Ask' }, { value: 'full', name: 'Full access' },
    ] };
    const picks = [];
    const ui = render('ModeMenuCard', { option, onPick: value => picks.push(value) });
    await ui.click('Full access');
    assert.deepEqual(picks, [], `Full access cannot be selected before the pending ${result} authentication result`);
    assert.equal(authenticate.mock.callCount(), 1);
    authentication.resolve(result === 'success' ? 'success' : 'cancelled');
    await tick();
    assert.deepEqual(picks, result === 'success' ? ['full'] : []);
    assert.equal(f.calls.length, 0);
  });
}

function modelMenu(t, extra = []) {
  const f = setup(t, { session: { config: modelConfig.concat(extra) } });
  const picks = [];
  const layer = render('ComposerMenuLayer', { card: 'none' });
  const ui = render('ModelMenuCard', { options: f.store.activeThread.config, agentId: 'codex',
    strings: layer.instance.menuStrings(), onPick: (id, value) => picks.push([id, value]) });
  return Object.assign(f, { ui, picks });
}

test('C-Z01 model main list, more-model search, empty results and clearing are interactive', async t => {
  const f = modelMenu(t);
  for (const name of ['Model 1', 'Model 2', 'Model 3', 'Model 4']) assert.ok(f.ui.find(name));
  assert.equal(f.ui.find('Model 5'), undefined);
  await f.ui.click('More models');
  const search = f.ui.nodes().find(node => node.type === 'TextInput');
  search.attrs.onChange('absent');
  f.ui.refresh();
  assert.ok(f.ui.texts().some(text => text.toLowerCase().includes('no models')));
  search.attrs.onChange('');
  f.ui.refresh();
  assert.ok(f.ui.find('Model 5'));
  await f.ui.click('Model 5');
  assert.deepEqual(f.picks, [['model', 'm5']]);
});

for (const kind of ['ratings', 'effort', 'select', 'boolean']) {
  test(`C-Z01 host-provided ${kind} configuration is rendered and selectable`, async t => {
    const extra = kind === 'effort' ? [{ id: 'effort', name: 'Reasoning', category: 'thought_level', type: 'select', value: 'low',
      choices: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }]
      : kind === 'select' ? [{ id: 'style', name: 'Style', category: 'model_config', type: 'select', value: 'short',
        choices: [{ value: 'short', name: 'Short' }, { value: 'long', name: 'Long' }] }]
        : kind === 'boolean' ? [{ id: 'fast', name: 'Fast', category: 'model_config', type: 'boolean', value: false }] : [];
    const f = modelMenu(t, extra);
    if (kind === 'ratings') {
      f.ui.instance.options[0].choices[0] = { value: 'sonnet', name: 'Sonnet 4' };
      f.ui.refresh();
      for (const label of ['Speed', 'Quality', 'Cost']) assert.ok(f.ui.find(label));
      const bars = f.ui.nodes().find(node => node.type === 'RatingBars');
      assert.deepEqual([bars.args[0].speed, bars.args[0].quality, bars.args[0].cost], [4, 4, 3]);
    } else {
      await f.ui.click(kind === 'effort' ? 'High' : kind === 'select' ? 'Long' : 'Fast');
      assert.deepEqual(f.picks, kind === 'effort' ? [['effort', 'high']] : kind === 'select' ? [['style', 'long']] : [['fast', true]]);
    }
  });
}

for (const outcome of ['updated list', 'unknown_method']) {
  test(`C-Z02 opening the model menu refreshes options, ${outcome}`, async t => {
    const f = page(t, { session: { config: modelConfig } });
    if (outcome === 'unknown_method') f.fail = () => Error('unknown_method');
    await f.ui.click('Model');
    await tick();
    assert.ok(f.ui.find('Model 1'));
    assert.equal(f.calls.filter(call => call.method === 'sessions.refreshModels').length, 1);
    if (outcome === 'updated list') {
      f.patch({ config: [{ ...modelConfig[0], choices: [{ value: 'new', name: 'New model' }] }] });
      f.ui.refresh();
      assert.ok(f.ui.find('New model'));
    }
  });
}

for (const action of ['create', 'change host', 'change agent']) {
  test(`C-Z03 role recommendations and reference after ${action}`, async t => {
    const f = setup(t);
    const options = modelConfig.concat([{ id: 'effort', category: 'thought_level', name: 'Reasoning',
      type: 'select', value: 'low', choices: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }]);
    const agents = [{ id: 'codex', name: 'Codex', available: true }, { id: 'claude', name: 'Claude', available: true }];
    f.store.hosts.push({ id: 'h2', name: 'Other desktop', connection: 'direct', signal: 'connected' });
    f.respond = request => {
      if (request.method === 'roles.list') return { roles: [{ ref: 'reviewer', title: 'Reviewer',
        description: 'Review code', suggests: { agent: 'codex', model: 'm2', effort: 'high' }, origin: { kind: 'user' } }] };
      if (request.method === 'agents.list') return agents;
      if (request.method === 'sessions.prepare') return { id: 'prepared', session: { config: options } };
      return { id: 'created', agentId: 'codex', status: 'ready', updatedAt: 1 };
    };
    const ui = render('NewSessionPage', { store: f.store, hosts: f.store.hosts, hostId: 'h1', agentId: 'codex',
      prompt: 'Review', agents, config: options });
    await ui.click('Model');
    await ui.click('Agent');
    await ui.click('Reviewer');
    if (action === 'create') {
      await ui.click('Start session');
      await tick();
      const create = f.calls.find(call => call.method === 'sessions.create');
      assert.equal(create.params.options.model, 'm2');
      assert.equal(create.params.options.effort, 'high');
      assert.equal(create.params.role, 'reviewer');
    } else {
      if (action === 'change agent') await ui.click('Model');
      await ui.click(action === 'change host' ? 'Computer' : 'Agent');
      await ui.click(action === 'change host' ? 'Other desktop' : 'Claude');
      assert.equal(ui.find('Reviewer'), undefined);
    }
  });
}

for (const speed of [false, true]) for (const cost of [false, true]) {
  test(`C-Z05 context categories expand with speed=${speed}, cost=${cost}`, async t => {
    const f = context(t, { session: { usage: { used: 60, size: 100, tokens: { input: 100, output: 20 },
      ...(cost ? { cost: { amount: 1.25, currency: 'USD' } } : {}) },
    ...(speed ? { speed: { last: { tokens: 100, ms: 2000, firstTokenMs: 200, approx: false }, recent: [],
      turn: { tokens: 200, ms: 4000, requests: 2, approx: 0 }, session: { tokens: 500, ms: 10000, requests: 5, approx: 0 } } } : {}) } });
    f.respond = () => ({ used: 60, size: 100, categories: [{ name: 'tools', tokens: 40, share: 0.4 }],
      lists: [{ name: 'tools', items: [{ name: 'read_file', tokens: '25' }, { name: 'write_file', tokens: '15' }] }], observedAt: 1 });
    await f.ui.instance.loadBreakdown();
    f.ui.refresh();
    await f.ui.click('tools');
    assert.ok(f.ui.find('read_file'));
    assert.ok(f.ui.find('write_file'));
    assert.ok(f.ui.find('25'));
    assert.ok(f.ui.find('15'));
    f.ui.instance.selectedList = null;
    f.ui.refresh();
    const text = f.ui.texts().join('\n');
    assert.equal(text.includes('$1.25'), cost);
    assert.equal(text.includes('50'), speed);
  });
}

for (const state of ['composing', 'slash']) {
  test(`C-Z06 Return prioritizes ${state} over sending`, async t => {
    const f = composer(t, { text: '', session: { commands: [{ name: 'compact' }] } });
    if (state === 'slash') {
      input(f.ui, '/com');
      assert.ok(f.ui.find('compact'));
      await key(f.ui, 2054);
      assert.equal(f.store.activeDraft.text, '/compact ');
    } else {
      editor(f.ui).attrs.onChange('你', { offset: 0, value: 'ni' });
      await key(f.ui, 2054);
      assert.equal(f.store.activeDraft.text, '你');
    }
    assert.deepEqual(f.methods(), []);
  });
}
