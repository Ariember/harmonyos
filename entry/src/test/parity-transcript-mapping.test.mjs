import test from 'node:test';
import assert from 'node:assert/strict';
import { currentPlanStep } from '../../../kettu_kit/src/main/ets/index.ts';
import { agent, user, tool, permission, transcript, screen, paint, visible } from './parity/transcript-fixture.mjs';
import { image } from './parity/transcript-media.mjs';

for (const approval of [true, false]) {
  test(`K01 approval=${approval} controls the number of user bubbles`, () => {
    const f = transcript([user({ approval })]);
    assert.equal(f.rows.length, approval ? 0 : 1);
    if (!approval) assert.equal(f.rows[0].entries[0].text, 'Please review');
  });
}
for (const [name, fields, label, session] of [
  ['from', { from: { sessionId: 'sender', title: 'Reviewer' } }, 'Reviewer', {}],
  ['device', { device: { id: 'tablet', name: 'iPad' } }, 'iPad', {}],
  ['kettu', { kettu: true }, 'Kettu', {}],
  ['subagent instructions', {}, 'Instructions', { origin: 'subagent' }],
]) {
  test(`K01 ${name} has a visible origin`, async t => {
    const f = transcript([user(fields)], session);
    assert.equal(f.rows.length, 1);
    visible(await screen(t, f), label);
  });
}

test('K02 streamed agent paragraphs keep completed rows and draw their attachment once', async t => {
  const prefix = 'Stable paragraph. '.repeat(200);
  const f = transcript([agent({ markdown: prefix + '\n\nTail', attachments: [image], streaming: true })]);
  const stable = f.rows[0];
  for (const delta of [' grows', '\n', 'another line']) {
    f.patch([{ op: 'entry.appendText', id: 'reply', text: delta }]);
    assert.equal(f.rows[0].markdown, stable.markdown);
    assert.equal(f.rows[0].revision, stable.revision);
  }
  assert.equal(f.thread.entries[0].text, prefix + '\n\nTail grows\nanother line');
  const ui = await screen(t, f);
  assert.equal(ui.nodes().filter(node => node.type === 'Image').length, 1);
  visible(ui, 'another line');
});

for (const streaming of [true, false]) for (const markdown of ['', 'Inspect the race']) for (const durationMs of [undefined, 1200]) {
  test(`K03 thought streaming=${streaming}, body=${Boolean(markdown)}, duration=${durationMs}`, async t => {
    const f = transcript([{ id: 'thought', kind: 'thought', streaming, markdown, durationMs }]);
    assert.equal(f.rows[0].work, true);
    assert.equal(f.thread.entries[0].streaming, streaming);
    assert.equal(f.thread.entries[0].durationMs, durationMs);
    const ui = await screen(t, f, { expanded: true });
    if (markdown) visible(ui, markdown);
    if (durationMs) visible(ui, '1.2s');
    assert.ok(ui.texts().some(text => /Think|Thought/.test(text)));
  });
}

const suggestion = { suggestion: { workflow_id: 'review', task: 'Review the branch', pace: 'thorough' } };
for (const [name, fields, expected] of [
  ['ordinary', {}, 'work'],
  ['structured', { structured: suggestion }, 'card'],
  ['elicitation', { elicitation: { kind: 'url', server: 'GitHub', url: 'https://github.com/login' } }, 'card'],
  ['answered', { permissionResult: { optionId: 'allow', kind: 'allow_once', name: 'Allowed once' } }, 'card'],
  ['permission wins structured and answered', { permission, structured: suggestion,
    permissionResult: { optionId: 'allow', kind: 'allow_once' } }, 'permission'],
]) {
  test(`K04 dispatch precedence ${name}`, () => {
    const f = transcript([tool({ title: 'suggest_workflow', ...fields })]);
    assert.equal(f.rows.length, 1);
    assert.equal(f.rows[0].work, expected === 'work');
    if (expected === 'permission') assert.equal(f.thread.entries[0].permission.requestId, 'permission-1');
  });
}

for (const fields of [
  { permission },
  { permission, structured: suggestion },
  { permission, structured: suggestion, elicitation: { server: 'GitHub', kind: 'url', url: 'https://github.com/login' } },
  { permission, structured: suggestion, elicitation: { server: 'GitHub', kind: 'url', url: 'https://github.com/login' },
    permissionResult: { optionId: 'allow', kind: 'allow_once' } },
]) {
  test(`K04 accumulating ${Object.keys(fields).join('+')} keeps permission first`, () => {
    const f = transcript([tool({ title: 'suggest_workflow', ...fields })]);
    assert.equal(f.rows[0].work, false);
    assert.equal(f.thread.entries[0].permission.requestId, 'permission-1');
  });
}

for (const statuses of [[], ['pending'], ['in_progress'], ['completed'], ['completed', 'completed'], ['in_progress', 'in_progress']]) {
  test(`K05 plan ${JSON.stringify(statuses)} leaves the transcript and selects the first active step`, async t => {
    const f = transcript([{ id: 'plan', kind: 'plan', items: statuses.map((status, i) => ({ content: `Step ${i}`, priority: 'medium', status })) }]);
    assert.deepEqual(f.rows, []);
    assert.deepEqual(f.thread.plan.map(step => step.status), statuses.map(status => status === 'completed' ? 'done' : status));
    const expectedIndex = statuses.includes('in_progress') ? statuses.indexOf('in_progress') : statuses.includes('pending') ? statuses.indexOf('pending') : statuses.length - 1;
    assert.equal(currentPlanStep(f.thread.plan), expectedIndex);
    const ui = await paint(t, 'PlanStrip', { steps: f.thread.plan, running: false });
    if (statuses.length && statuses.some(status => status !== 'completed')) {
      visible(ui, `Step ${expectedIndex}`);
      await ui.click(`Step ${expectedIndex}`);
      for (let i = 0; i < statuses.length; i++) visible(ui, `Step ${i}`);
    } else assert.deepEqual(ui.texts(), []);
  });
}

for (const kind of ['subagent', 'session_started']) for (const exists of [true, false]) for (const online of [true, false]) for (const status of ['running', 'awaiting_permission', 'failed']) {
  test(`K06 ${kind} exists=${exists} online=${online} status=${status}`, async t => {
    const f = transcript([{ id: 'child-entry', kind, sessionId: 'child' }]);
    const opened = [];
    const child = { ...f.summary, id: 'host/child', sessionId: 'child', title: 'Worker', origin: kind === 'subagent' ? 'subagent' : 'user',
      status, phase: status, attention: status === 'awaiting_permission' ? 'needs_you' : 'none' };
    const parent = { ...f.summary, id: 'host/session' };
    const ui = await screen(t, f, { store: { sessions: exists ? [parent, child] : [parent] }, props: { online, onOpenSession: id => opened.push(id) } });
    const title = exists ? 'Worker' : kind === 'session_started' ? 'Started a session' : 'Subagent';
    visible(ui, title);
    await ui.click(title);
    assert.deepEqual(opened, !exists && kind === 'session_started' ? [] : ['host/child']);
    if (exists && status === 'awaiting_permission') assert.ok(ui.texts().some(text => /Waiting|Needs you|permission|approval/i.test(text)));
    if (exists && status === 'failed') assert.ok(ui.texts().some(text => /failed/i.test(text)));
  });
}

for (const [name, fields, expected] of [
  ['legacy senderId', { senderId: 'parent' }, 'parent'],
  ['full from', { from: { sessionId: 'parent', title: 'Planner' } }, 'Planner'],
  ['ended report', { from: { sessionId: 'parent', title: 'Planner', ended: { agent: 'Codex', stopReason: 'end_turn' } } }, 'Codex'],
]) {
  test(`K07 session_message ${name} stays between adjacent replies`, async t => {
    const f = transcript([agent({ id: 'before' }), { ...user(), id: 'message', kind: 'session_message', ...fields }, agent({ id: 'after' })]);
    assert.deepEqual(f.thread.entries.map(entry => entry.id), ['before', 'message', 'after']);
    visible(await screen(t, f), expected);
  });
}

for (const [cause, action] of [['agent_stopped', 'Resume'], ['out_of_credit', 'View usage'], ['reports_paused', 'Retry']]) {
  test(`K08 notice cause=${cause} exposes recovery`, async t => {
    const f = transcript([{ id: 'notice', kind: 'notice', title: 'Agent stopped', description: 'Host details', severity: 'error', cause }],
      { origin: 'user', status: 'ready' });
    const ui = await screen(t, f);
    visible(ui, 'Host details');
    assert.ok(ui.find(action), `${cause} must expose ${action}`);
  });
}

for (const [status, label] of [['in_progress', 'Compacting context'], ['failed', "Couldn't compact"], ['cancelled', 'Compaction cancelled'], ['completed', 'Context compacted']]) {
  test(`K09 compaction ${status} replaces only the adjacent earlier marker`, async t => {
    const f = transcript([{ id: 'old', kind: 'compaction', status: 'completed', summary: 'Old summary' },
      { id: 'new', kind: 'compaction', status, summary: 'Retained summary' }]);
    assert.deepEqual(f.rows.map(row => row.id), ['new']);
    const ui = await screen(t, f);
    visible(ui, label);
    if (status === 'completed') {
      await ui.click(ui.texts().find(text => text.includes(label)));
      visible(ui, 'Retained summary');
    }
  });
}

for (const [stopReason, label] of [['cancelled', 'Cancelled'], ['max_tokens', 'token limit'], ['max_turn_requests', 'request limit'], ['refusal', 'Refused'], ['end_turn', 'Worked']]) {
  test(`K10 ${stopReason} retains its duration and distinct visible result`, async t => {
    const f = transcript([user(), agent(), { id: 'end', kind: 'turn_end', stopReason, durationMs: 2100 }]);
    assert.equal(f.thread.entries.at(-1).durationMs, 2100);
    const ui = await screen(t, f);
    if (stopReason === 'refusal') assert.ok(ui.texts().some(text => text.includes('Refused') || text.includes('Declined')));
    else visible(ui, label);
  });
}
test('K10 repeated end_turn accumulates duration in one closing footer', () => {
  const f = transcript([user(), agent(), { id: 'end1', kind: 'turn_end', stopReason: 'end_turn', durationMs: 1200 },
    agent({ id: 'reply2' }), { id: 'end2', kind: 'turn_end', stopReason: 'end_turn', durationMs: 2300 }]);
  const closings = f.rows.filter(row => row.entries.some(entry => entry.kind === 'turn_end'));
  assert.equal(closings.length, 1, 'one user turn must have one closing duration');
  assert.equal(closings[0].entries[0].durationMs, 3500);
});

for (const [event, fields, label] of [
  ['branch', { branch: 'feature/parity' }, 'feature/parity'],
  ['commit', { commits: [{ oid: 'a'.repeat(40), subject: 'Add parity tests' }, { oid: 'b'.repeat(40), subject: 'Fix output' }], more: 4 }, 'Add parity tests'],
  ['push', { upstream: 'origin/main', count: 3 }, 'origin/main'],
  ['pull_request', { url: 'https://github.com/KettuAI/harmonyos/pull/10' }, '#10'],
]) {
  test(`K11 git ${event} survives the wire and renders its payload`, async t => {
    const f = transcript([{ id: 'git', kind: 'git', event, ...fields }]);
    assert.equal(f.rows.length, 1, 'Git event was dropped');
    const ui = await screen(t, f);
    visible(ui, label);
    if (event === 'commit') { visible(ui, 'Fix output'); visible(ui, '4'); }
    if (event === 'push') visible(ui, '3');
    if (event === 'pull_request') assert.ok(ui.nodes().some(node => node.attrs.onClick));
  });
}

for (const action of ['create', 'update', 'restore', 'delete']) for (const state of ['exists', 'trash', 'deleted']) {
  test(`K12 artifact action=${action} state=${state}`, async t => {
    const f = transcript([{ id: 'artifact-entry', kind: 'artifact', artifactId: 'doc', title: 'Design document', version: 2, writes: 1, action }]);
    const artifact = { id: 'doc', sessionId: 'session', title: 'Design document', type: 'document',
      project: '/project', version: 4, updatedAt: 1000 };
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'artifacts.list');
      return state === 'exists' && !request.params.deleted || state === 'trash' && request.params.deleted ? [artifact] : [];
    } });
    await ui.store.refreshArtifacts('host');
    await ui.settle();
    assert.equal(ui.store.artifacts.length, state === 'exists' ? 1 : 0);
    assert.equal(ui.store.deletedArtifacts.length, state === 'trash' ? 1 : 0);
    visible(ui, 'Design document');
    if (state === 'trash') assert.ok(ui.find('Restore'));
    else if (state === 'deleted') {
      assert.equal(ui.find('Restore'), undefined);
      assert.ok(ui.texts().some(text => /deleted|removed/i.test(text)));
    } else assert.ok(ui.nodes().some(node => node.attrs.onClick), 'existing artifact must open');
  });
}

for (const summarize of [true, false]) {
  test(`K13 takeover summarize=${summarize} keeps carried history and omitted turns`, async t => {
    const f = transcript([{ id: 'takeover', kind: 'takeover', agentId: 'codex', turns: 3, omitted: 2,
      carried: '[Turn 1, the user]\nKeep the data\n[Turn 2, Codex]\nChecked', summarize }]);
    assert.equal(f.rows.length, 1);
    const ui = await screen(t, f);
    visible(ui, '3');
    await ui.click(ui.texts().find(text => text.includes('took over')));
    visible(ui, 'Keep the data');
    visible(ui, summarize ? 'summarize' : '2 earlier turns');
  });
}

for (const layer of ['project', 'global']) for (const status of ['written', 'undone', 'proposed', 'accepted', 'declined']) {
  test(`K14 memory ${layer}/${status} routes to its proper owner`, async t => {
    const f = transcript([{ id: 'memory', kind: 'memory', layer, status, action: 'remember', title: 'Use hvigor',
      draft: { title: 'Use hvigor', description: 'Build command', body: 'Run hvigor' } }]);
    assert.equal(f.rows[0].work, layer === 'project', 'only project memory belongs in work groups');
    const ui = await screen(t, f, { expanded: true });
    visible(ui, 'Use hvigor');
    if (layer === 'global' && status === 'proposed') {
      assert.ok(ui.find('Allow') || ui.find('Approve'));
      assert.ok(ui.find('Decline') || ui.find('Deny'));
    }
  });
}

for (const [event, fields, label] of [['handed_back', { durationMs: 2200 }, '2'], ['paused', { app: 'Terminal' }, 'Terminal']]) {
  test(`K15 control_note ${event} retains divider details`, async t => {
    const f = transcript([{ id: 'control', kind: 'control_note', surface: 'terminal', event, ...fields }]);
    assert.equal(f.rows.length, 1);
    visible(await screen(t, f), label);
  });
}

for (const status of ['done', 'dropped', 'cancelled']) for (const deliverable of [
  { kind: 'pull_request', url: 'https://github.com/KettuAI/harmonyos/pull/10' },
  { kind: 'document', artifactId: 'doc', version: 2, title: 'Design v2' },
  { kind: 'file', title: 'Export', path: '/project/report.txt', detail: 'Build report' },
  { kind: 'link', title: 'Reference', url: 'https://example.com/report', detail: 'Build report' },
]) {
  test(`K16 task_delivery ${status}/${deliverable.kind} has a usable deliverable`, async t => {
    const f = transcript([{ id: 'delivery', kind: 'task_delivery', taskId: 'task', title: 'Review result', status,
      steps: 3, durationMs: 12000, deliverables: [deliverable] }]);
    assert.equal(f.rows.length, 1);
    const ui = await screen(t, f);
    visible(ui, 'Review result');
    visible(ui, deliverable.title ?? '#10');
    if (deliverable.kind === 'document') {
      const target = ui.nodes().find(node => node.args.some(arg => arg?.version === 2 || arg?.deliverable?.version === 2));
      assert.ok(target, 'document navigation must retain delivered version 2');
    }
  });
}

test('K17 plugin denial keeps its place, plugin, request, reason and following text', async t => {
  const f = transcript([agent({ id: 'before', markdown: 'Before denial' }),
    { id: 'denial', kind: 'plugin_denial', pluginId: 'policy', plugin: 'Project policy', request: 'rm report.txt', reason: 'Keep reports', after: 'before' },
    agent({ id: 'after', markdown: 'After denial' })]);
  assert.deepEqual(f.rows.map(row => row.id), ['before', 'denial', 'after']);
  const ui = await screen(t, f);
  for (const label of ['Before denial', 'Project policy', 'rm report.txt', 'Keep reports', 'After denial']) visible(ui, label);
});

for (const [kind, fields, model] of [
  ['bot_dispatch', { requestId: 'request', botId: 'bot', targetHostId: 'remote', targetHostName: 'Remote', sessionId: 'worker', title: 'Fix tests', projectPath: '/project', projectName: 'App', status: 'running' }, 'botDispatch'],
  ['bot_handoff', { botId: 'bot', botName: 'Scout', botHandle: 'scout', prompt: 'Review', status: 'sent', botSessionId: 'main' }, 'botHandoff'],
  ['bot_change', { action: 'role_edit', botId: 'bot', bot: { name: 'Scout' }, target: 'role', summary: 'New role', outcome: { kind: 'failed', message: 'Host rejected change' } }, 'botChange'],
]) {
  test(`K18 ${kind} preserves live card payload and host errors`, () => {
    const f = transcript([{ id: 'bot-entry', kind, ...fields }]);
    const entry = f.thread.entries[0];
    assert.equal(entry.kind, kind);
    assert.equal(entry[model].botId, 'bot');
    if (kind === 'bot_dispatch') {
      assert.equal(entry.botDispatch.targetHostId, 'remote');
      assert.equal(entry.botDispatch.sessionId, 'worker');
      f.patch([{ op: 'entry.update', id: 'bot-entry', changes: { status: 'failed', error: 'Remote denied' } }]);
      assert.equal(f.thread.entries[0].botDispatch.error, 'Remote denied');
    }
    if (kind === 'bot_handoff') assert.equal(entry.botHandoff.botSessionId, 'main');
    if (kind === 'bot_change') assert.equal(entry.botChange.outcome.message, 'Host rejected change');
  });
}
for (const fields of [{ action: 'future_action' }, { action: 'update', outcome: { kind: 'future_outcome' } }]) {
  test(`K18 bot_change unknown ${JSON.stringify(fields)} stays a non-actionable placeholder`, () => {
    const f = transcript([{ id: 'future-bot', kind: 'bot_change', botId: 'bot', ...fields }]);
    assert.equal(f.thread.entries.length, 1);
    assert.equal(f.thread.entries[0].kind, 'unsupported');
  });
}

for (const mode of ['spec', 'html']) for (const status of ['active', 'waiting', 'submitted', 'dismissed']) {
  test(`K19 genui ${mode}/${status} preserves the card rather than a host-only row`, async t => {
    const f = transcript([{ id: 'card', kind: 'genui', format: 1, title: 'Pick a release', mode, status,
      interaction: 'passive', state: {}, spec: { format: 1, body: [{ type: 'text', content: 'Release 1' }] }, html: '<p>Release 1</p>' }]);
    const ui = await screen(t, f);
    visible(ui, 'Pick a release');
    if (mode === 'spec') visible(ui, 'Release 1');
    else assert.ok(ui.nodes().some(node => node.type === 'Web'));
  });
}

for (const entry of [{ id: 'unknown', kind: 'future_entry' },
  { id: 'unknown', kind: 'agent', streaming: false }, { id: 'unknown', kind: 'tool', title: 'Missing status and content' }]) {
  test(`K20 ${entry.kind} ${entry.title ?? ''} preserves its position as unsupported`, async t => {
    const f = transcript([agent({ id: 'before', markdown: 'Left reply' }), entry, agent({ id: 'after', markdown: 'Right reply' })]);
    assert.deepEqual(f.thread.entries.map(item => item.id), ['before', 'unknown', 'after']);
    assert.equal(f.thread.entries[1].kind, 'unsupported');
    const ui = await screen(t, f);
    visible(ui, 'Left reply');
    visible(ui, 'Right reply');
    assert.ok(ui.texts().some(text => /host|computer/i.test(text)));
  });
}
