import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, ToolTimes, workParts } from '../../../kettu_kit/src/main/ets/index.ts';
import { tool, ref, markdown, permission, transcript, screen, visible, contentOrder } from './parity/transcript-fixture.mjs';
import { image, audio } from './parity/transcript-media.mjs';

for (const [kind, icon, verb, count] of [
  ['read', 'doc', 'Read', 'read'], ['edit', 'edit', 'Edited', 'edit'],
  ['delete', 'trash', 'Deleted', 'edit'], ['move', 'edit', 'Moved', 'edit'],
  ['search', 'search', 'Searched', 'search'], ['execute', 'terminal', 'Ran', 'execute'],
  ['think', 'brain', 'Thought', 'other'], ['fetch', 'globe', 'Fetched', 'fetch'],
  ['switch_mode', 'plan', 'same tool', 'other'], ['other', 'sparkles', 'Used', 'other'],
]) {
  test(`U01 ${kind} has the correct category, icon, title and completed count`, async t => {
    const f = transcript([tool({ title: 'same tool', toolKind: kind, content: [markdown('same output')] })]);
    assert.equal(f.thread.entries[0].tool.category, kind);
    assert.deepEqual(workParts(f.thread.entries), [{ kind: count, count: 1 }]);
    const ui = await screen(t, f, { expanded: true });
    visible(ui, verb);
    visible(ui, 'same output');
    assert.ok(ui.nodes().some(node => node.type === 'KettuIcon' && node.args[0].icon === icon));
  });
}

for (const [status, mapped, marker] of [['pending', 'pending'], ['in_progress', 'running'],
  ['completed', 'done'], ['failed', 'error', 'Failed'], ['cancelled', 'cancelled', 'Stopped']]) {
  test(`U02 ${status} keeps an independent result marker`, async t => {
    const f = transcript([tool({ status })]);
    assert.equal(f.thread.entries[0].tool.status, mapped);
    const ui = await screen(t, f, { expanded: true });
    visible(ui, 'read output');
    if (marker) visible(ui, marker);
    assert.equal(workParts(f.thread.entries).length, status === 'completed' ? 1 : 0);
  });
}

for (const [kind, heading] of [['execute', 'Output'], ['read', 'Content'], ['other', 'Result']]) {
  test(`U03 ${kind} unwraps output and keeps markdown/ref/markdown order`, async t => {
    const f = transcript([tool({ toolKind: kind, content: [markdown('```\nA\n```'), ref(image), markdown('B')] })]);
    const ui = await screen(t, f, { expanded: true });
    contentOrder(ui, ['A', 'image', 'B']);
    visible(ui, heading);
  });
}

const changes = [
  ['two files', [{ type: 'diff', path: 'a.txt', oldText: 'old A', newText: 'new A' }, { type: 'diff', path: 'b.txt', oldText: 'old B', newText: 'new B' }]],
  ['same file twice', [{ type: 'diff', path: 'a.txt', oldText: 'first', newText: 'second' }, { type: 'diff', path: 'a.txt', oldText: 'second', newText: 'third' }]],
  ['new file', [{ type: 'diff', path: 'new.txt', oldText: null, newText: 'created' }]],
  ['delete to empty', [{ type: 'diff', path: 'deleted.txt', oldText: 'removed', newText: '' }]],
];
for (const [name, content] of changes) {
  test(`U04 ${name} keeps every diff and the changed lines`, async t => {
    const f = transcript([tool({ toolKind: 'edit', content })]);
    const diffs = f.thread.entries[0].tool.diffs;
    assert.deepEqual(diffs.map(diff => diff.path), content.map(diff => diff.path));
    for (let i = 0; i < content.length; i++) {
      assert.deepEqual(diffs[i].lines.filter(line => line.kind === 'remove').map(line => line.text), content[i].oldText == null ? [] : [content[i].oldText]);
      assert.deepEqual(diffs[i].lines.filter(line => line.kind === 'add').map(line => line.text), content[i].newText ? [content[i].newText] : []);
    }
    const ui = await screen(t, f, { expanded: true });
    for (const change of content) visible(ui, change.path);
  });
}

test('U04 permission review retains both files in a multi-file diff', async t => {
  const f = transcript([tool({ toolKind: 'edit', permission, content: changes[0][1] })]);
  const ui = await screen(t, f);
  visible(ui, 'a.txt');
  visible(ui, 'b.txt');
  assert.equal(ui.nodes().filter(node => node.type === 'DiffBlock').length, 2);
});

test('U05 mixed markdown, image, markdown and audio retains four-block order', async t => {
  const f = transcript([tool({ content: [markdown('A'), ref(image), markdown('B'),
    ref({ ...audio, name: 'Voice note' })] })]);
  contentOrder(await screen(t, f, { expanded: true }), ['A', 'image', 'B', 'Voice note']);
});

for (const [id, extra] of [
  ['U06', { content: [{ type: 'digest', of: 'markdown', size: 120000, lines: 420 }] }],
  ['U07', { rawInput: null, rawInputDigest: { size: 120000, lines: 420 }, content: [] }],
]) {
  test(`${id} digest expansion fetches sessions.entry once and replaces the same entry`, async t => {
    const f = transcript([tool({ title: 'Large output', ...extra })]);
    const ui = await screen(t, f, { expanded: true, respond: request => {
      assert.equal(request.method, 'sessions.entry');
      assert.deepEqual(request.params, { sessionId: 'session', entryId: 'tool' });
      return tool({ content: [markdown('Complete output')], rawInput: 'Complete input' });
    } });
    await ui.settle();
    assert.equal(ui.calls.length, 1, 'expanded digest must read its complete entry');
    assert.equal(ui.store.threads['host/session'].entries[0].id, 'tool');
    visible(ui, id === 'U07' ? 'Complete input' : 'Complete output');
    for (const view of ui.views) view.refresh();
    assert.equal(ui.calls.length, 1, 'a concurrent redraw must share the entry request');
  });
  test(`${id} failed digest fetch retains the summary and retries successfully`, async t => {
    const f = transcript([tool({ title: 'Large output', ...extra })]);
    let attempts = 0;
    const ui = await screen(t, f, { expanded: true, respond: request => {
      assert.equal(request.method, 'sessions.entry');
      if (++attempts === 1) throw Error('Entry unavailable');
      return tool({ content: [markdown('Complete output')], rawInput: 'Complete input' });
    } });
    await ui.settle();
    assert.equal(ui.calls.length, 1);
    visible(ui, 'Large output');
    visible(ui, 'Entry unavailable');
    await ui.click('Retry');
    assert.equal(ui.calls.length, 2);
    assert.equal(ui.store.threads['host/session'].entries[0].id, 'tool');
    visible(ui, id === 'U07' ? 'Complete input' : 'Complete output');
  });
}

for (const [name, pieces] of [
  ['newline chunks', ['a\n', 'b\n']],
  ['three backticks', ['a\n```\n', 'b\n']],
  ['four backticks', ['a\n````\n', 'b\n']],
  ['empty chunk', ['a\n', '', 'b\n']],
  ['tail window', ['x'.repeat(65536), 'tail\n']],
]) {
  test(`U08 appendOutput ${name} preserves prefix blocks and newline metadata`, () => {
    const prefix = ref({ kind: 'link', uri: 'https://example.com/log', name: 'Log' });
    const f = transcript([tool({ content: [prefix], status: 'in_progress' })]);
    const firstBlock = f.wire.threads.get('session').entries[0].content[0];
    for (const text of pieces) f.patch([{ op: 'entry.appendOutput', id: 'tool', text }]);
    const content = f.wire.threads.get('session').entries[0].content;
    assert.equal(content[0], firstBlock);
    assert.equal(content.length, 2);
    assert.equal(content[1].trailingNewline, pieces.join('').endsWith('\n'));
    const output = pieces.join('');
    const retained = output.length > 65536 ? '…\n' + output.slice(-65536) : output;
    assert.equal(parseMarkdown(f.thread.entries[0].tool.output)[0].code, retained.replace(/\n$/, ''));
  });
}

for (const scenario of ['loaded running', 'observed start', 'completed', 'switched session']) {
  test(`U09 tool timing ${scenario}`, () => {
    const times = new ToolTimes();
    times.update('one', [{ id: 'loaded', tool: { status: 'running' } }], 100);
    if (scenario === 'loaded running') {
      assert.equal(times.start('loaded'), undefined);
      assert.equal(times.duration('loaded'), undefined);
      return;
    }
    times.update('one', [{ id: 'new', tool: { status: 'running' } }], 200);
    if (scenario === 'observed start') { assert.equal(times.start('new'), 200); return; }
    times.update('one', [{ id: 'new', tool: { status: 'done' } }], 800);
    if (scenario === 'completed') {
      assert.equal(times.start('new'), undefined);
      assert.equal(times.duration('new'), 600);
    } else {
      times.update('two', [{ id: 'new', tool: { status: 'running' } }], 900);
      assert.equal(times.start('new'), undefined);
      assert.equal(times.duration('new'), undefined);
    }
  });
}

for (const status of ['completed', 'in_progress', 'failed']) for (const valid of [true, false]) {
  test(`U10 suggest_workflow ${status} valid=${valid} only dispatches readable completed suggestions`, () => {
    const input = valid ? { workflow_id: 'review', task: 'Review branch', pace: 'thorough' } : { workflow_id: 'review' };
    const f = transcript([tool({ title: 'mcp__kettu__suggest_workflow', status, rawInput: JSON.stringify(input) })]);
    assert.equal(f.rows[0].work, !(status === 'completed' && valid));
  });
}

for (const status of ['completed', 'failed']) for (const saved of [true, false]) {
  test(`U11 create_workflow ${status} saved=${saved} shows confirmed result or problem location`, async t => {
    const structured = saved ? { saved: true, workflow_id: 'workflow', name: 'Review workflow' }
      : { saved: false, problems: [{ at: 'steps[1].agent', message: 'Unknown agent' }] };
    const f = transcript([tool({ title: 'create_workflow', status, structured })]);
    assert.equal(f.rows[0].work, false);
    const ui = await screen(t, f);
    visible(ui, saved ? 'Review workflow' : 'Unknown agent');
    if (!saved) visible(ui, 'steps[1].agent');
  });
}

for (const title of ['report_step', 'pick_step_agents']) for (const status of ['completed', 'failed']) {
  test(`U12 ${title} ${status} displays rejected checks even when transport completed`, async t => {
    const lines = [{ check: 'document', ok: false, detail: 'Missing verification' }];
    const f = transcript([tool({ title, status, rawInput: title === 'report_step' ? '{"outcome":"done"}'
      : '{"picks":[{"step":"review","agent":"codex"}]}', structured: { accepted: false,
      next: { kind: 'retry' }, checks: title === 'report_step' ? lines : [{ step: 'review', lines }] } })]);
    assert.equal(f.rows[0].work, false);
    const ui = await screen(t, f);
    visible(ui, 'Missing verification');
    assert.ok(ui.texts().some(text => /not accepted|rejected|refused|not passed|failed/i.test(text)));
    visible(ui, title === 'report_step' ? 'reports again' : 'picks again');
  });
}
