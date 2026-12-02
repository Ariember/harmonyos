import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, card, renderComponent, genui, entryId, sessionId, palette, visible, control, change, click, rpc } from './parity/requests-fixture.mjs';

const text = content => ({ type: 'text', content });
const regions = [{ value: 'sg-1', label: 'Singapore', description: 'Low latency' }, { value: 'jp-1', label: 'Japan', description: 'Backup region' }];
const slider = { type: 'slider', bind: 'nodes', label: 'Nodes', min: 1, max: 8, step: 1 };
const table = {
  type: 'table', columns: [{ key: 'name', label: 'Suite' }, { key: 'ms', label: 'Duration', numeric: true, sortable: true }],
  rows: [{ id: 'r1', name: 'relay.test', ms: 20 }, { id: 'r2', name: 'noise.test', ms: 3 }, { id: 'r3', name: 'state.test', ms: 100 }],
  searchable: true, filters: [{ label: 'Relay', key: 'name', value: 'relay.test' }],
  selectable: 'multi', bindSelection: 'selected', defaultSort: { key: 'ms', desc: false },
};

async function submitState(f, ui, expected) {
  await click(ui, 'Apply');
  const calls = f.calls.filter(call => call.method === 'genui.submit');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.sessionId, sessionId);
  assert.equal(calls[0].params.entryId, entryId);
  assert.equal(calls[0].params.action, 'apply');
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(calls[0].params.state[key], value, key);
}

for (const direction of ['vertical', 'horizontal']) {
  test(`G01 N01 stack ${direction} keeps child order and layout direction`, async t => {
    const ui = await card(setup(t, [genui([{ type: 'stack', direction, children: [text('First child'), text('Second child')] }])]));
    visible(ui, 'First child');
    visible(ui, 'Second child');
    assert.ok(ui.texts().indexOf('First child') < ui.texts().indexOf('Second child'));
    const first = ui.find('First child');
    assert.ok(first.parent && ui.nodes().some(node => node.type === (direction === 'vertical' ? 'Column' : 'Row') &&
      node.children.some(child => child === first || child.children?.includes(first))), 'Stack uses its declared direction');
  });
}
test('G01 N02 two-column grid renders bound metric and badge', async t => {
  const ui = await card(setup(t, [genui([{ type: 'grid', columns: 2, children: [
    { type: 'metric', label: 'Monthly', expr: 'nodes * 32', prefix: '$', precision: 0 }, { type: 'badge', text: 'Live', tone: 'ok' },
  ] }])]));
  visible(ui, '$96');
  visible(ui, 'Live');
  const grid = ui.nodes().find(node => node.type === 'Grid' || node.type === 'GridRow');
  assert.ok(grid, 'Grid must render a native grid');
  assert.ok(grid.attrs.columnsTemplate === '1fr 1fr' || grid.args[0]?.columns === 2, 'Grid must have two columns');
});
test('G01 N03 tabs initially show t1 and switch visible children', async t => {
  const ui = await card(setup(t, [genui([{ type: 'tabs', defaultTab: 't1', tabs: [
    { id: 't1', label: 'Configuration', children: [text('Configuration content')] },
    { id: 't2', label: 'Estimate', children: [text('Estimate content')] },
  ] }])]));
  visible(ui, 'Configuration content');
  assert.equal(ui.find('Estimate content'), undefined);
  await click(ui, 'Estimate');
  visible(ui, 'Estimate content');
  assert.equal(ui.find('Configuration content'), undefined);
});
test('G01 N04 collapsible section opens by default and toggles content visibility', async t => {
  const ui = await card(setup(t, [genui([{ type: 'section', title: 'Inputs', collapsible: true, defaultOpen: true, children: [text('Inside section')] }])]));
  visible(ui, 'Inside section');
  await click(ui, 'Inputs');
  assert.equal(ui.find('Inside section'), undefined);
  await click(ui, 'Inputs');
  visible(ui, 'Inside section');
});
test('G01 N05 divider remains a visible separate block between siblings', async t => {
  const ui = await card(setup(t, [genui([text('Above rule'), { type: 'divider' }, text('Below rule')])]));
  const nodes = ui.nodes();
  const rule = control(ui, 'Divider');
  assert.ok(nodes.indexOf(ui.find('Above rule')) < nodes.indexOf(rule));
  assert.ok(nodes.indexOf(rule) < nodes.indexOf(ui.find('Below rule')));
});
test('G01 N06 interpolation rerenders when the bound region changes', async t => {
  const f = setup(t, [genui([text('Hello {{region}}'), { type: 'segmented', bind: 'region', options: regions }])]);
  const ui = await card(f);
  visible(ui, 'Hello sg-1');
  await click(ui, 'Japan');
  visible(ui, 'Hello jp-1');
  assert.equal(ui.find('Hello sg-1'), undefined);
  await submitState(f, ui, { region: 'jp-1' });
});
for (const nodes of [3, 4]) {
  test(`G01 N07 metric evaluates ${nodes} * 32 with prefix and zero precision`, async t => {
    const raw = genui([{ type: 'metric', label: 'Monthly', expr: 'nodes * 32', prefix: '$', precision: 0 }]);
    raw.state.nodes = nodes;
    const ui = await card(setup(t, [raw]));
    visible(ui, 'Monthly');
    visible(ui, `$${nodes * 32}`);
  });
}
for (const [tone, color] of [['ok', palette.success], ['warn', palette.warning], ['danger', palette.danger]]) {
  test(`G01 N08 badge ${tone} preserves text and semantic color`, async t => {
    const ui = await card(setup(t, [genui([{ type: 'badge', text: 'Service status', tone }])]));
    visible(ui, 'Service status');
    assert.equal(ui.find('Service status').attrs.fontColor, color);
  });
}
test('G01 N09 progress binds nodes * 10 against max=100', async t => {
  const ui = await card(setup(t, [genui([{ type: 'progress', label: 'Capacity', expr: 'nodes * 10', max: 100 }])]));
  visible(ui, 'Capacity');
  const progress = control(ui, 'Progress');
  assert.equal(progress.args[0].value, 30);
  assert.equal(progress.args[0].total, 100);
});
test('G01 N10 key-value rows evaluate expressions and retain monospace', async t => {
  const ui = await card(setup(t, [genui([{ type: 'kv', items: [{ label: 'Region', expr: 'region', mono: true }, { label: 'Nodes', expr: 'nodes' }] }])]));
  for (const value of ['Region', 'sg-1', 'Nodes', '3']) visible(ui, value);
  assert.ok(ui.find('sg-1').attrs.fontFamily, 'Monospace value has a font family');
});
for (const tone of ['ok', 'warn', 'danger']) {
  test(`G01 N11 callout retains title, interpolated content and ${tone} tone`, async t => {
    const ui = await card(setup(t, [genui([{ type: 'callout', title: 'Failover', content: 'Check {{region}}', tone }])]));
    visible(ui, 'Failover');
    visible(ui, 'Check sg-1');
    const color = { ok: palette.success, warn: palette.warning, danger: palette.danger }[tone];
    assert.ok(ui.nodes().some(node => node.attrs.fontColor === color || node.attrs.border?.color === color));
  });
}

for (const operation of ['numeric sort', 'search', 'filter', 'single select', 'multi select', 'select all visible']) {
  test(`G02 N12 table ${operation} changes actual visible rows or bound selection`, async t => {
    const f = setup(t, [genui([{ ...table, selectable: operation === 'single select' ? 'single' : 'multi' }])]);
    const ui = await card(f);
    for (const row of table.rows) visible(ui, row.name);
    if (operation === 'numeric sort') {
      assert.ok(ui.texts().indexOf('noise.test') < ui.texts().indexOf('relay.test'));
      assert.ok(ui.texts().indexOf('relay.test') < ui.texts().indexOf('state.test'));
      await click(ui, 'Duration ↑');
      visible(ui, 'Duration ↓');
      assert.ok(ui.texts().indexOf('state.test') < ui.texts().indexOf('relay.test'));
    } else if (operation === 'search') {
      change(ui, 'TextInput', 'noise');
      visible(ui, 'noise.test');
      assert.equal(ui.find('relay.test'), undefined);
      assert.equal(ui.find('state.test'), undefined);
    } else if (operation === 'filter' || operation === 'select all visible') {
      await click(ui, 'Relay');
      visible(ui, 'relay.test');
      assert.equal(ui.find('noise.test'), undefined);
      if (operation === 'select all visible') {
        await click(ui, 'Select all');
        await submitState(f, ui, { selected: ['r1'] });
      }
    } else {
      await click(ui, 'relay.test');
      await click(ui, 'noise.test');
      await submitState(f, ui, { selected: operation === 'single select' ? 'r2' : ['r1', 'r2'] });
    }
  });
}
for (const chartType of ['bar', 'line', 'donut']) {
  for (const deselect of [false, true]) {
  test(`G02 N13 ${chartType} chart ${deselect ? 'deselects' : 'selects'} bound data`, async t => {
    const f = setup(t, [genui([{ type: 'chart', chartType, bindSelected: 'day', data: [{ label: 'Mon', value: 12 }, { label: 'Tue', value: 18 }] }])]);
    const ui = await card(f);
    visible(ui, 'Mon');
    visible(ui, 'Tue');
    await click(ui, 'Tue');
    if (deselect) await click(ui, 'Tue');
    await submitState(f, ui, { day: deselect ? '' : 'Tue' });
  });
  }
}
for (const value of [1, 4, 8]) {
  test(`G03 N14 slider moves to ${value} and recomputes metric`, async t => {
    const f = setup(t, [genui([slider, { type: 'metric', label: 'Monthly', expr: 'nodes * 32', prefix: '$', precision: 0 }])]);
    const ui = await card(f);
    const native = control(ui, 'Slider');
    assert.deepEqual([native.args[0].min, native.args[0].max, native.args[0].step], [1, 8, 1]);
    change(ui, 'Slider', value);
    visible(ui, `$${value * 32}`);
    await submitState(f, ui, { nodes: value });
  });
}
for (const [input, expected] of [['0', 1], ['1', 1], ['5', 5], ['8', 8], ['9', 8]]) {
  test(`G03 N15 number_input ${input} respects bounds`, async t => {
    const f = setup(t, [genui([{ type: 'number_input', bind: 'nodes', label: 'Exact nodes', min: 1, max: 8, step: 1 }])]);
    const ui = await card(f);
    change(ui, 'TextInput', input);
    await submitState(f, ui, { nodes: expected });
  });
}
for (const value of [1, 8]) {
  test(`N15 number_input step buttons disable at ${value}`, async t => {
    const raw = genui([{ type: 'number_input', bind: 'nodes', label: 'Exact nodes', min: 1, max: 8, step: 1 }]);
    raw.state.nodes = value;
    const f = setup(t, [raw]);
    const ui = await card(f);
    const buttons = ui.nodes().filter(node => node.type === 'Button' && node.args[0] !== 'Apply');
    assert.ok(buttons.some(node => node.attrs.enabled === false), 'The outward step must be disabled at the bound');
    await submitState(f, ui, { nodes: value });
  });
}
for (const [start, icon, expected] of [[1, 'plus', 2], [8, 'minus', 7]]) {
  test(`N15 number_input ${icon} steps from ${start} to ${expected}`, async t => {
    const raw = genui([{ type: 'number_input', bind: 'nodes', label: 'Exact nodes', min: 1, max: 8, step: 1 }]);
    raw.state.nodes = start;
    const f = setup(t, [raw]);
    const ui = await card(f);
    const glyph = ui.nodes().find(node => node.type === 'KettuIcon' && node.args[0]?.icon === icon);
    assert.ok(glyph, `The ${icon} step control must be rendered`);
    await ui.click(glyph);
    await submitState(f, ui, { nodes: expected });
  });
}
for (const multiline of [false, true]) {
  for (const input of ['', 'ab\ncd', '123456']) {
    test(`G03 N16 text_input multiline=${multiline}, input=${JSON.stringify(input)}`, async t => {
      const f = setup(t, [genui([{ type: 'text_input', bind: 'notes', label: 'Notes', multiline, maxLength: 5 }])]);
      const ui = await card(f);
      const type = multiline ? 'TextArea' : 'TextInput';
      const field = control(ui, type);
      assert.equal(field.attrs.maxLength, 5);
      change(ui, type, input);
      await submitState(f, ui, { notes: input.slice(0, 5) });
    });
  }
}
for (const value of [false, true]) {
  test(`G03 N17 switch sends boolean ${value}`, async t => {
    const f = setup(t, [genui([{ type: 'switch', bind: 'ha', label: 'High availability' }])]);
    const ui = await card(f);
    change(ui, 'Toggle', value);
    await submitState(f, ui, { ha: value });
  });
}
for (const [id, type] of [['N18', 'segmented'], ['N19', 'select'], ['N20', 'radio_group']]) {
  for (const value of ['sg-1', 'jp-1']) {
    test(`G03 ${id} ${type} saves option value ${value}, preserving labels and descriptions`, async t => {
      const f = setup(t, [genui([{ type, bind: 'region', label: 'Region', columns: 2, options: regions }])]);
      const ui = await card(f);
      visible(ui, 'Singapore');
      if (type === 'select') await click(ui, 'Singapore');
      if (type === 'radio_group') { visible(ui, 'Low latency'); visible(ui, 'Backup region'); }
      await click(ui, regions.find(region => region.value === value).label);
      await submitState(f, ui, { region: value });
    });
  }
}
test('G03 N21 checkbox_group adds and removes options while retaining string-array state', async t => {
  const f = setup(t, [genui([{ type: 'checkbox_group', bind: 'tags', label: 'Tags', options: [
    { value: 'prod', label: 'Production' }, { value: 'staging', label: 'Staging' },
  ] }])]);
  const ui = await card(f);
  await click(ui, 'Staging');
  await click(ui, 'Production');
  await submitState(f, ui, { tags: ['staging'] });
});
for (const value of ['2026-01-01', '2026-06-01', '2027-01-01']) {
  test(`G03 N22 date_picker selects ${value} within min/max`, async t => {
    const f = setup(t, [genui([{ type: 'date_picker', bind: 'date', label: 'Launch', min: '2026-01-01', max: '2027-01-01' }])]);
    const ui = await card(f);
    const node = control(ui, 'DatePicker');
    const [year, month, day] = value.split('-').map(Number);
    assert.ok(node.args[0].start && node.args[0].end, 'Date picker must apply both date bounds');
    change(ui, 'DatePicker', { year, month: month - 1, day });
    await submitState(f, ui, { date: value });
  });
}

for (const [visibleWhen, disabledWhen, shown, enabled] of [
  [{ key: 'ha', eq: true }, undefined, true, true], [{ key: 'ha', eq: false }, undefined, false, false],
  [undefined, { key: 'ha', eq: true }, true, false], [undefined, { key: 'ha', eq: false }, true, true],
]) {
  const rule = visibleWhen ? 'visibleWhen' : 'disabledWhen';
  test(`N23 button ${rule} checks ha=${(visibleWhen ?? disabledWhen).eq}, visible=${shown}, enabled=${enabled}`, async t => {
    const f = setup(t, [genui([{ type: 'button', actionId: 'deploy', label: 'Deploy', behavior: 'submit', visibleWhen, disabledWhen }])]);
    const ui = await card(f);
    visible(ui, 'Cluster estimator');
    assert.equal(!!ui.find('Deploy'), shown);
    if (shown) {
      const node = ui.find('Deploy');
      assert.equal(node.attrs.enabled !== false, enabled);
      await click(ui, 'Deploy');
    }
    assert.equal(f.calls.filter(call => call.method === 'genui.submit').length, enabled ? 1 : 0);
  });
}
test('G04 rapid edits debounce one save with latest draft, host state synchronizes in place', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t, [genui([slider, text('Nodes {{nodes}}')])]);
  const ui = await card(f);
  for (const value of [4, 5, 6]) change(ui, 'Slider', value);
  assert.equal(f.calls.length, 0);
  t.mock.timers.tick(401);
  await new Promise(resolve => setImmediate(resolve));
  const saved = f.calls.filter(call => call.method === 'genui.saveState');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].params.state.nodes, 6);
  f.patch([{ op: 'entry.update', id: entryId, changes: { state: { ...genui([]).state, nodes: 7 } } }]);
  ui.instance.row = f.store.conversation.find(row => row.entries.some(entry => entry.id === entryId));
  ui.refresh();
  visible(ui, 'Nodes 7');
  change(ui, 'Slider', 8);
  for (const node of ui.nodes()) node.instance?.aboutToDisappear?.();
  t.mock.timers.tick(401);
  assert.equal(f.calls.filter(call => call.method === 'genui.saveState').length, 1);
});
test('G05 N23 Reset restores initial values after editing', async t => {
  const f = setup(t, [genui([slider, { type: 'button', actionId: 'reset', label: 'Reset values', behavior: 'reset' }])]);
  const ui = await card(f);
  change(ui, 'Slider', 7);
  await click(ui, 'Reset values');
  await submitState(f, ui, genui([]).initialState);
});
for (const copy of [{ copyExpr: 'nodes * 32' }, { copyText: 'Region {{region}}' }, {}]) {
  test(`G05 N23 Copy ${Object.keys(copy)[0] ?? 'state JSON'} reports copied without submitting`, async t => {
    const f = setup(t, [genui([{ type: 'button', actionId: 'copy', label: 'Copy config', behavior: 'copy', ...copy }])]);
    const ui = await card(f);
    await click(ui, 'Copy config');
    visible(ui, 'Copied');
    assert.equal(f.calls.filter(call => call.method === 'genui.submit').length, 0);
  });
}
for (const outcome of ['success', 'failure']) {
  test(`G06 node submission ${outcome} sends current state once and displays settlement or error`, async t => {
    const raw = genui([slider]);
    const f = setup(t, [raw]);
    let finish;
    f.reply = () => new Promise((resolve, reject) => { finish = outcome === 'success' ? resolve : () => reject(new Error('Fixture submit failed')); });
    const ui = await card(f);
    change(ui, 'Slider', 6);
    await click(ui, 'Apply');
    await click(ui, 'Apply');
    rpc(f, 'genui.submit', { sessionId, entryId, action: 'apply', label: 'Apply', state: { ...raw.state, nodes: 6 } });
    finish();
    await new Promise(resolve => setImmediate(resolve));
    ui.refresh();
    if (outcome === 'failure') visible(ui, 'Fixture submit failed');
    else {
      f.patch([{ op: 'entry.update', id: entryId, changes: { status: 'submitted', state: { ...raw.state, nodes: 6 } } }]);
      const settled = await card(f);
      visible(settled, 'Submitted');
      assert.equal(settled.find('Apply'), undefined);
      await click(settled, 'Cluster estimator');
      assert.equal(control(settled, 'Slider').attrs.enabled, false);
    }
  });
}
for (const [status, online, busy] of [['submitted', true, false], ['waiting', false, false], ['waiting', true, true]]) {
  for (const node of [slider, { type: 'number_input', bind: 'nodes', label: 'Nodes', min: 1, max: 8 },
    { type: 'text_input', bind: 'notes', label: 'Notes' }, { type: 'switch', bind: 'ha', label: 'High availability' },
    ...['segmented', 'select', 'radio_group', 'checkbox_group'].map(type => ({ type, label: 'Region', bind: type === 'checkbox_group' ? 'tags' : 'region', options: regions })),
    { type: 'date_picker', bind: 'date', label: 'Launch' }]) {
    test(`G03 ${node.type} status=${status}, online=${online}, busy=${busy} prevents mutation`, async t => {
      const f = setup(t, [genui([node], { status })]);
      let finish;
      if (busy) {
        f.reply = () => new Promise(resolve => { finish = resolve; });
        t.after(() => finish?.());
      }
      const ui = await card(f, { online });
      visible(ui, 'Cluster estimator');
      if (status === 'submitted') await click(ui, 'Cluster estimator');
      if (busy) await click(ui, 'Apply');
      const nativeType = { slider: 'Slider', number_input: 'TextInput', text_input: 'TextInput', switch: 'Toggle', date_picker: 'DatePicker' }[node.type];
      const field = nativeType ? control(ui, nativeType) : ui.find('Singapore');
      assert.ok(field, `${node.type} must remain visible in read-only details`);
      const ancestors = [];
      for (let current = field; current?.attrs; current = current.parent) ancestors.push(current);
      assert.ok(ancestors.some(current => current.attrs.enabled === false), `${node.type} must be disabled`);
      assert.equal(f.calls.length, busy ? 1 : 0);
    });
  }
}
for (const operation of ['Dismiss', 'Save artifact', 'Open artifact']) {
  for (const outcome of ['success', 'failure', 'offline']) {
    test(`G07 ${operation} ${outcome}`, async t => {
      const raw = genui([], { mode: 'html', html: '<p>Promotable content</p>',
        ...(operation === 'Open artifact' ? { artifactId: 'artifact-existing' } : {}) });
      const f = setup(t, [raw]);
      f.reply = async () => {
        if (outcome === 'failure') throw new Error('Fixture action refused');
        return { artifactId: 'artifact-new', version: 1 };
      };
      if (outcome === 'offline') f.store.hosts[0].connection = 'offline';
      const ui = await renderComponent('SessionDetailPage', { store: f.store, sessionId: f.id });
      visible(ui, operation);
      await click(ui, operation);
      if (operation === 'Open artifact') {
        assert.equal(f.calls.filter(call => call.method === 'genui.promote').length, 0);
        const preview = ui.nodes().find(node => node.type === 'ArtifactPreview');
        assert.ok(preview, 'Open artifact must navigate to its viewer');
        assert.equal(preview.args[0].art.id, 'artifact-existing');
        assert.equal(preview.args[0].art.hostId, 'host');
      } else if (outcome === 'offline') assert.equal(f.calls.length, 0);
      else {
        rpc(f, operation === 'Dismiss' ? 'genui.dismiss' : 'genui.promote', { sessionId, entryId });
        if (outcome === 'failure') visible(ui, 'Fixture action refused');
        else if (operation === 'Save artifact') {
          const preview = ui.nodes().find(node => node.type === 'ArtifactPreview');
          assert.ok(preview, 'Promotion must navigate to the returned artifact');
          assert.equal(preview.args[0].art.id, 'artifact-new');
          assert.equal(preview.args[0].art.hostId, 'host');
        }
        else {
          f.patch([{ op: 'entry.update', id: entryId, changes: { status: 'dismissed' } }]);
          visible(await card(f), 'Dismissed');
        }
      }
    });
  }
}

// Inspect the actual ArkWeb proxy registered by the component, without naming a prospective component API.
function htmlMessage(ui, message) {
  const web = control(ui, 'Web');
  const proxy = web.attrs.javaScriptProxy;
  assert.ok(proxy?.object && proxy.methodList?.length, 'HTML GenUI must register its ArkWeb message bridge');
  const receive = proxy.object[proxy.methodList[0]];
  assert.equal(typeof receive, 'function');
  receive.call(proxy.object, JSON.stringify(message));
  ui.refresh();
}
for (const mode of ['success', 'failure']) {
  test(`G06 HTML submit ${mode} includes action, state and payload exactly once`, async t => {
    const raw = genui([], { mode: 'html', html: '<button id="send">Send</button>' });
    const f = setup(t, [raw]);
    let finish;
    f.reply = () => new Promise((resolve, reject) => { finish = mode === 'success' ? resolve : () => reject(new Error('HTML submit refused')); });
    const ui = await card(f);
    const message = { type: 'submit', action: 'send', state: { nodes: 5 }, payload: { approved: true } };
    htmlMessage(ui, message);
    htmlMessage(ui, message);
    rpc(f, 'genui.submit', { sessionId, entryId, action: 'send', state: { nodes: 5 }, payload: { approved: true } });
    finish();
    await new Promise(resolve => setImmediate(resolve));
    ui.refresh();
    if (mode === 'failure') visible(ui, 'HTML submit refused');
  });
}
for (const isDark of [false, true]) {
  for (const status of ['waiting', 'submitted', 'dismissed']) {
    test(`G08 HTML theme dark=${isDark}, status=${status}, resize/state message behavior`, async t => {
      const f = setup(t, [genui([], { mode: 'html', html: '<p>Embedded fixture</p>', status })]);
      const ui = await card(f, { isDark });
      visible(ui, 'Cluster estimator');
      if (status !== 'waiting') await click(ui, 'Cluster estimator');
      htmlMessage(ui, { type: 'resize', height: 480 });
      assert.equal(control(ui, 'Web').attrs.height, 480);
      htmlMessage(ui, { type: 'setState', patch: { nodes: 7 } });
      if (status === 'waiting') {
        htmlMessage(ui, { type: 'submit', action: 'save' });
        const submitted = f.calls.find(call => call.method === 'genui.submit');
        assert.ok(submitted, 'An HTML submit message must send the changed state to the host');
        assert.equal(submitted.params.state.nodes, 7);
      } else assert.equal(f.calls.length, 0);
    });
  }
}
for (const url of ['https://outside.example', 'file:///private/file', 'javascript:alert(1)']) {
  test(`G08 HTML external navigation ${url.split(':')[0]} is intercepted`, async t => {
    const ui = await card(setup(t, [genui([], { mode: 'html', html: '<p>Embedded fixture</p>' })]));
    const handler = control(ui, 'Web').attrs.onOverrideUrlLoading;
    assert.equal(typeof handler, 'function', 'External navigation needs a production interception handler');
    assert.equal(handler({ getRequestUrl: () => url, isMainFrame: () => true }), true);
  });
}
test('G08 unknown future node preserves readable siblings and current controls', async t => {
  const f = setup(t, [genui([text('Before future node'), { type: 'future_widget_v2', payload: 42 }, text('After future node'), slider])]);
  const ui = await card(f);
  visible(ui, 'Before future node');
  visible(ui, 'After future node');
  change(ui, 'Slider', 4);
  await submitState(f, ui, { nodes: 4 });
});
