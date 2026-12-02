import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolTimes } from '../../../kettu_kit/src/main/ets/model/Conversation.ts';
import { snapshot, session, storeFixture, renderRelated, click, visible } from './parity/related-fixtures.mjs';

// Wire fields and actions follow iOS WorkflowSuggestion.swift and HostClient+Tasks.swift.
import { workflow, round, task } from './parity/related-workflow-fixtures.mjs';
const suggestion = (extra = {}) => ({
  id: 'suggestion1', sessionId: 's1', purpose: 'start', source: { kind: 'library', workflowId: 'release' },
  workflow, hash: 'a'.repeat(64), approves: true, task: 'Ship the release', title: 'Release app',
  pace: 'thorough', agentId: 'codex', tools: [], facts: { runs: 0, worktree: true },
  answer: { kind: 'waiting' }, createdAt: 1, ...extra,
});
const progress = (kind, state, error) => ({ item: { kind, ref: 'tool1', tool: 'mcp', title: 'Build service', name: 'Release workflow', version: '1', step: 'build' }, state, ...(error ? { error } : {}) });
const toolEntry = (name, output, input = {}) => ({
  id: 'tool1', kind: 'tool', timestamp: 1, title: name, status: 'completed',
  rawInput: JSON.stringify(input), structured: output, content: [{ type: 'markdown', markdown: JSON.stringify(output) }],
});

async function sessionUI(entries, extra = {}, handleRequest) {
  const parsed = snapshot(entries, extra);
  const { store, calls } = storeFixture({
    activeThread: parsed.thread, conversation: parsed.rows, toolTimes: new ToolTimes(), activeConfig: extra.session?.config ?? [],
    activeSummary: { ...session, ...extra.session, id: 'h1/s1', hostId: 'h1', hostName: 'Desk', agentName: 'Codex' },
    ...extra.storeExtra,
    async requestHost(hostId, method, params) {
      calls.push([hostId, method, params]);
      if (handleRequest) return handleRequest(method, params);
      if (method === 'workflows.suggestions') return extra.suggestions ?? [];
      if (method === 'tasks.get') return extra.taskView ?? task();
      if (method === 'artifacts.comments') return [{ id: 'c1', anchor: { path: 'document.md', version: 2, text: '', missing: false }, comments: [{ author: { person: 'Owner' }, body: 'Missing migration instructions', createdAt: 1 }] }];
      if (method === 'tasks.sessions') return [{ ...session, id: 'step1' }];
      if (method.startsWith('tasks.')) return extra.taskView ?? task();
      if (method === 'workflows.settings') return { suggest: true, agents: [{ agentId: 'codex', allowed: true, byDefault: true }] };
      if (method === 'workflows.answerSuggestion') return { ...extra.suggestions[0], answer: params.answer === 'start' ? { kind: 'started', taskId: 'task1', items: [] } : params.answer === 'save' ? { kind: 'saved', workflowId: 'release' } : { kind: { decline: 'declined', reconsider: 'waiting', another: 'waiting', not_save: 'not_saved' }[params.answer] } };
      throw new Error(`Unexpected workflow RPC ${method}`);
    },
  });
  const ui = await renderRelated('SessionDetailPage', { store, hideComposer: true });
  return { ...parsed, ui, store, calls };
}

async function suggestionUI(card, output = { suggestion: { id: card.id } }) {
  return sessionUI([toolEntry(card.purpose === 'save' ? 'create_workflow' : 'suggest_workflow', output)], { suggestions: [card] });
}

for (const phase of ['waiting', 'starting', 'failed', 'started']) {
  test(`W01 suggestion ${phase} exposes start progress, recovery or task navigation`, async () => {
    const items = [progress('install', 'done'), progress('add', 'done'), progress('start', phase === 'failed' ? 'failed' : 'running', phase === 'failed' ? 'Agent unavailable' : undefined)];
    const answer = phase === 'waiting' ? { kind: phase } : { kind: phase, items, taskId: 'task1' };
    const { ui, calls } = await suggestionUI(suggestion({ answer }));
    if (phase === 'starting') {
      visible(ui, 'Build service'); visible(ui, 'Release workflow'); visible(ui, 'Build');
    } else if (phase === 'started') {
      await click(ui, 'Open task');
      assert.ok(ui.texts().some(t => t.includes('Release app')));
    } else {
      if (phase === 'failed') visible(ui, 'Agent unavailable');
      await click(ui, phase === 'failed' ? 'Retry' : 'Start');
      assert.ok(calls.some(c => c[1] === 'workflows.answerSuggestion' && c[2].id === 'suggestion1' && c[2].answer === 'start'));
    }
  });
}

for (const [action, reply] of [['Edit', null], ['Another way', 'another'], ['Details', null]]) {
  test(`W02 pending suggestion ${action}`, async () => {
    const { ui, store, calls } = await suggestionUI(suggestion());
    if (action === 'Another way') await click(ui, 'Details');
    await click(ui, action);
    if (reply) assert.ok(calls.some(c => c[1] === 'workflows.answerSuggestion' && c[2].answer === reply));
    else if (action === 'Edit') assert.ok(store.activeDraft.text.includes('workflow'));
    else { visible(ui, 'Pace'); visible(ui, 'Who does each step'); assert.ok(ui.find('View workflow file')); }
  });
}

for (const [answer, action, expected] of [
  [{ kind: 'waiting' }, 'Do it here', 'decline'], [{ kind: 'declined' }, 'Use it instead', 'reconsider'],
]) {
  test(`W03 ${action} answers the same suggestion`, async () => {
    const { ui, calls } = await suggestionUI(suggestion({ answer }));
    await click(ui, action);
    assert.ok(calls.some(c => c[1] === 'workflows.answerSuggestion' && c[2].id === 'suggestion1' && c[2].answer === expected));
  });
}

for (const [state, action, reply] of [['waiting', 'Save', 'save'], ['waiting', 'Not now', 'not_save'], ['saved', 'Open', null]]) {
  test(`W04 save confirmation ${state} ${action}`, async () => {
    const { ui, calls } = await suggestionUI(suggestion({ purpose: 'save', answer: { kind: state, workflowId: 'release' } }));
    await click(ui, action);
    if (reply) assert.ok(calls.some(c => c[1] === 'workflows.answerSuggestion' && c[2].answer === reply));
    else visible(ui, 'Release workflow');
  });
}

for (const changed of [false, true]) {
  test(`W04 legacy approval ${changed ? 'requires re-review after a version conflict' : 'approves the displayed hash'}`, async () => {
    const oldHash = 'a'.repeat(64), newHash = 'b'.repeat(64);
    let entry = { id: 'release', source: 'agent', name: 'Release workflow', workflow,
      problems: [], approval: 'pending', hash: oldHash, pins: {}, file: '/app/release.workflow.json' };
    let approvals = 0;
    const { ui, calls } = await sessionUI(
      [toolEntry('create_workflow', { saved: true, workflow_id: 'release', name: 'Release workflow' })], {},
      async (method, params) => {
        if (method === 'workflows.suggestions') return [];
        if (method === 'workflows.list') return [entry];
        if (method === 'workflows.read') return { entry, text: JSON.stringify(entry.workflow) };
        if (method === 'workflows.approve') {
          approvals++;
          if (changed && approvals === 1) {
            entry = { ...entry, hash: newHash, approval: 'changed', workflow: { ...workflow, steps: workflow.steps.map(step => step.id === 'verify' ? { ...step, prompt: 'New verification required' } : step) } };
            throw Object.assign(new Error('Workflow file changed'), { code: 'conflict' });
          }
          assert.equal(params.hash, changed ? newHash : oldHash);
          entry = { ...entry, approval: 'approved' };
          return entry;
        }
        throw new Error(`Unexpected workflow RPC ${method}`);
      });
    await click(ui, 'Approve');
    assert.deepEqual(calls.filter(c => c[1] === 'workflows.approve').map(c => c[2]), [{ workflowId: 'release', hash: oldHash }]);
    if (changed) {
      visible(ui, 'look at it again before you approve');
      assert.equal(approvals, 1, 'A conflict must not silently approve the changed file');
      visible(ui, 'New verification required');
      await click(ui, 'Approve');
      assert.deepEqual(calls.filter(c => c[1] === 'workflows.approve').map(c => c[2].hash), [oldHash, newHash]);
    }
    assert.equal(entry.approval, 'approved');
  });
}

for (const field of ['Task', 'Pace', 'Workflow', 'Who does each step', 'Start']) {
  test(`W05 legacy ${field} choice reaches tasks.start while the first step keeps session configuration`, async () => {
    const entries = [
      { id: 'release', source: 'official', name: 'Release workflow', workflow, hash: 'a'.repeat(64), approval: 'official', problems: [], pins: {} },
      { id: 'fast-release', source: 'official', name: 'Fast release', workflow: { ...workflow, name: 'Fast release' }, hash: 'c'.repeat(64), approval: 'official', problems: [], pins: {} },
    ];
    const input = { workflow_id: 'release', task: 'Ship the release', pace: 'thorough' };
    const { ui, calls } = await sessionUI([toolEntry('suggest_workflow', { suggestion: { ...input, workflow_name: 'Release workflow' } }, input)],
      { session: { ...session, config: [
        { id: 'model', category: 'model', name: 'Model', type: 'select', value: 'model-a', choices: [{ value: 'model-a', name: 'Model A' }] },
        { id: 'mode', category: 'mode', name: 'Mode', type: 'select', value: 'ask', choices: [{ value: 'ask', name: 'Ask' }] },
      ] } },
      async (method, params) => {
        if (method === 'workflows.suggestions') return [];
        if (method === 'workflows.list') return entries;
        if (method === 'workflows.read') return { entry: entries.find(e => e.id === params.workflowId) };
        if (method === 'workflows.settings') return { suggest: true, agents: [{ agentId: 'codex', allowed: true, byDefault: true }] };
        if (method === 'tasks.get') return task({ id: 'task-created' });
        if (method === 'tasks.sessions') return [];
        if (method === 'tasks.start') return task({ id: 'task-created', text: params.text, pace: params.pace, pins: params.pins ?? {} });
        throw new Error(`Unexpected legacy workflow RPC ${method}`);
      });
    if (field === 'Task') {
      const editor = ui.nodes().find(n => ['TextArea', 'TextInput'].includes(n.type) && n.args[0]?.text === 'Ship the release');
      assert.ok(editor, 'The suggested task text must be editable');
      editor.attrs.onChange('Ship with rollback instructions'); ui.refresh();
    } else if (field === 'Pace') await click(ui, 'Quick');
    else if (field === 'Workflow') { await click(ui, 'Choose the workflow'); await click(ui, 'Fast release'); }
    else if (field === 'Who does each step') {
      await click(ui, 'Edit'); await click(ui, 'Verify'); await click(ui, 'Model A');
    }
    await click(ui, 'Start');
    const starts = calls.filter(c => c[1] === 'tasks.start'); assert.equal(starts.length, 1);
    const params = starts[0][2];
    assert.equal(params.text, field === 'Task' ? 'Ship with rollback instructions' : 'Ship the release');
    assert.equal(params.pace, field === 'Pace' ? 'quick' : 'thorough');
    assert.equal(params.workflowId, field === 'Workflow' ? 'fast-release' : 'release');
    assert.equal(params.agentId, 'codex'); assert.deepEqual(params.options, { model: 'model-a' });
    assert.deepEqual(params.from, { sessionId: 's1' });
    assert.deepEqual(params.pins ?? {}, field === 'Who does each step' ? { verify: { agentId: 'codex', model: 'model-a', effort: null } } : {});
    visible(ui, 'Release app');
  });
}

async function taskUI(view = task(), storeExtra = {}) {
  const result = await sessionUI([], { session: { ...session, origin: 'task', task: { taskId: 'task1', stepId: 'build', roundId: 'round1' } }, taskView: view, storeExtra });
  await click(result.ui, 'Open task');
  return result;
}

for (const destination of ['Timeline', 'Flowchart', 'Build', 'Round 1', 'Release notes', 'Open session']) {
  test(`W06 task capsule reaches ${destination} and retains task identity`, async () => {
    const { ui } = await taskUI(task({ deliverables: [{ kind: 'document', artifactId: 'art1', version: 2, title: 'Release notes' }] }));
    await click(ui, destination);
    visible(ui, destination === 'Open session' ? 'Build' : 'Release app');
  });
}

for (const [choice, pick] of [['Auto', null], ['Codex', { agentId: 'codex', model: null, effort: null }], ['Model A', { agentId: 'codex', model: 'model-a', effort: null }], ['High', { agentId: 'codex', model: 'model-a', effort: 'high' }]]) {
  for (const blocked of [false, true]) {
    test(`W07 ${blocked ? 'blocked' : 'inactive'} step pins ${choice} immediately`, async () => {
      const { ui, calls } = await taskUI(task({ rounds: [], steps: [{ id: 'build', name: 'Build', state: blocked ? 'waiting' : 'not_reached', rounds: 0 }], pins: { build: { agentId: 'claude-code', model: null, effort: null } }, waiting: blocked ? [{ stepId: 'build', since: 1, blocked: { kind: 'no_agent' } }] : [] }),
        choice === 'Codex' ? { agentOptionsByHost: { h1: [{ agentId: 'codex', config: [] }] } } : {});
      await click(ui, 'Build');
      if (choice === 'High') await click(ui, 'Model A');
      await click(ui, choice);
      assert.ok(calls.some(c => c[1] === 'tasks.pin' && c[2].taskId === 'task1' && c[2].stepId === 'build' && c[2].pick?.agentId === pick?.agentId && c[2].pick?.model === pick?.model && c[2].pick?.effort === pick?.effort));
    });
  }
}

for (const reason of ['unsupported harness', 'self review', 'quota exhausted']) {
  test(`W07 step picker disables ${reason}`, async () => {
    const limits = reason === 'quota exhausted' ? [{ window: 'five_hour', label: '5h', usedPercent: 100,
      state: 'reached', resetsAt: Date.now() + 3600000, observedAt: Date.now() }] : [];
    const view = task({ workflow: { ...workflow, steps: workflow.steps.map(step => step.id === 'verify'
      ? { ...step, reviewOf: reason === 'self review' ? ['build'] : [] } : step) },
      rounds: [round({ state: 'done' })], waiting: [{ stepId: 'verify', since: 1, blocked: { kind: 'no_agent' } }] });
    const { ui, calls } = await taskUI(view, {
      hostAgentsByHost: { h1: [{ id: 'codex', name: 'Codex', state: 'ready' },
        ...(reason === 'unsupported harness' ? [{ id: 'gemini', name: 'Gemini', state: 'ready' }] : [])] },
      usageLimitHosts: [{ id: 'h1', name: 'Desk', connected: true, agents: [{ id: 'codex', name: 'Codex', limits }] }],
    });
    await click(ui, 'Verify');
    if (reason === 'unsupported harness') assert.equal(ui.find('Gemini'), undefined);
    else {
      visible(ui, reason === 'self review' ? "It doesn't review its own work" : 'window is full until');
      const node = ui.find('Model A'); assert.ok(node);
      const before = calls.filter(c => c[1] === 'tasks.pin').length;
      await ui.click(node);
      assert.equal(calls.filter(c => c[1] === 'tasks.pin').length, before);
    }
  });
}

for (const name of ['report_step', 'pick_step_agents']) {
  for (const [accepted, next] of [[true, 'review'], [true, 'start'], [false, 'retry'], [false, 'stuck']]) {
    test(`W08 ${name} accepted=${accepted} next=${next} renders a dedicated check card`, async () => {
      const output = { accepted, checks: [{ check: name === 'report_step' ? 'document' : 'model', ok: accepted, detail: accepted ? undefined : 'Document needs changes' }], next: { kind: next, steps: ['review'] } };
      const { ui } = await sessionUI([toolEntry(name, output, { outcome: 'ready', note: 'Build verified', picks: [{ stepId: 'review', agentId: 'claude', reason: 'Independent review' }] })]);
      visible(ui, accepted ? 'Accepted' : 'Refused');
      if (name === 'pick_step_agents') visible(ui, 'Independent review');
      if (!accepted) visible(ui, 'Document needs changes');
      await click(ui, 'What Kettu said');
      visible(ui, JSON.stringify(output));
    });
  }
}

for (const approve of [true, false]) {
  test(`W09 review ${approve ? 'approves' : 'sends back with note and unresolved comments'} the exact round`, async () => {
    const view = task({ needsYou: true, needs: [{ kind: 'review', stepId: 'build', roundId: 'round1' }], rounds: [round({ state: 'reviewing', outcome: 'ready', document: { artifactId: 'art1', version: 2, title: 'Release notes' } })] });
    const { ui, calls } = await taskUI(view);
    await click(ui, 'Release notes');
    await click(ui, 'Add a note');
    const editor = ui.nodes().find(n => n.args[0]?.placeholder === 'A note for Codex (optional)');
    assert.ok(editor); editor.attrs.onChange(approve ? 'Ready to verify' : 'Fix release date'); ui.refresh();
    if (!approve) visible(ui, 'comment');
    await click(ui, approve ? 'Approve, go to Verify' : 'Send back');
    assert.ok(calls.some(c => c[1] === 'tasks.review' && c[2].taskId === 'task1' && c[2].roundId === 'round1' && c[2].approve === approve && c[2].note === (approve ? 'Ready to verify' : 'Fix release date')));
  });
}

test('W09 sent-back step shows sender, issues and remaining attempts', async () => {
  const { ui } = await taskUI(task({ rounds: [round({ id: 'round2', n: 2, state: 'working', sentBack: {
    stepId: 'review', roundId: 'round1', by: 'person', note: 'Fix release date', comments: ['Missing migration instructions'], count: 1, limit: 3,
  } })] }));
  visible(ui, 'Fix release date'); visible(ui, 'Missing migration instructions'); visible(ui, '2');
});

for (const outcome of [undefined, 'ship', 'revise']) {
  test(`W10 human step outcome ${outcome ?? 'unselected'} controls submission and routing`, async () => {
    const { ui, calls } = await taskUI(task({ needsYou: true, needs: [{ kind: 'person', stepId: 'review', roundId: 'round1' }], rounds: [round({ stepId: 'review', state: 'person', by: null, pickedBy: { kind: 'person' }, sessionId: null })] }));
    if (!outcome) { const submit = ui.find('Choose an outcome'); assert.ok(submit); assert.equal(submit.attrs.enabled, false); }
    else {
      await click(ui, outcome);
      const editor = ui.nodes().find(n => n.args[0]?.placeholder === 'A note with your answer (optional)');
      assert.ok(editor); editor.attrs.onChange('Decision from release owner'); ui.refresh();
      const submit = ui.nodes().filter(n => n.type === 'Text' && n.args[0] === outcome).at(-1);
      assert.ok(submit); await ui.click(submit); await new Promise(resolve => setImmediate(resolve));
      assert.ok(calls.some(c => c[1] === 'tasks.answer' && c[2].roundId === 'round1' && c[2].outcome === outcome && c[2].note === 'Decision from release owner'));
    }
  });
}

for (const reason of ['permission', 'unusable', 'no_agent', 'limit', 'no_report', 'merge_failed']) {
  test(`W11 ${reason} exposes the applicable task recovery action`, async () => {
    const blocked = ['unusable', 'no_agent', 'limit'].includes(reason);
    const why = { kind: reason, agentId: 'codex', why: 'not_ready', resetsAt: Date.now() + 3600000 };
    const need = reason === 'permission' ? { kind: 'asking', stepId: 'build', roundId: 'round1', sessionId: 'step1' }
      : blocked ? { kind: 'blocked', stepId: 'build', reason: why }
      : reason === 'merge_failed' ? { kind: 'end_merge', stepId: 'build', conflicts: ['app.ts'], error: 'Merge conflict' }
      : { kind: 'stuck', stepId: 'build', roundId: 'round1', reason, detail: 'Recover build' };
    const { ui, calls } = await taskUI(task({ needsYou: true, needs: [need],
      waiting: blocked ? [{ stepId: 'build', since: 1, blocked: why }] : [],
      rounds: blocked ? [] : [round({ state: reason === 'permission' ? 'working' : 'stuck', asking: reason === 'permission',
        ...(reason === 'no_report' ? { stuck: { reason, detail: 'Recover build' } } : {}),
        ...(reason === 'merge_failed' ? { merge: { branches: ['fix/build'], conflicts: ['app.ts'], error: 'Merge conflict' } } : {}),
      })],
    }));
    if (reason === 'permission') {
      await click(ui, 'Open session'); assert.ok(calls.some(c => c[0] === 'openSession' && c[1] === 'h1/step1'));
    } else if (reason === 'limit') visible(ui, 'until');
    else {
      if (reason === 'merge_failed') { visible(ui, 'app.ts'); visible(ui, 'Merge conflict'); }
      await click(ui, 'Retry');
      assert.ok(calls.some(c => c[1] === 'tasks.retry' && c[2].taskId === 'task1' && c[2].stepId === 'build'));
    }
  });
}

test('W12 supplementary task note clears only after acknowledgment and does not advance the flow', async () => {
  const { ui, calls } = await taskUI();
  await click(ui, 'Add a note');
  const editor = ui.nodes().find(n => n.type === 'TextArea' || n.type === 'TextInput');
  assert.ok(editor); editor.attrs.onChange('Include migration instructions');
  await click(ui, 'Add');
  assert.ok(calls.some(c => c[1] === 'tasks.note' && c[2].text === 'Include migration instructions'));
  assert.equal(calls.filter(c => ['tasks.answer', 'tasks.review', 'tasks.retry'].includes(c[1])).length, 0);
  assert.equal(ui.nodes().find(n => n.type === editor.type)?.args[0].text ?? '', '');
});

for (const status of ['done', 'dropped', 'cancelled']) {
  for (const kind of ['document', 'file', 'link', 'pull_request']) {
    test(`W13 task_delivery ${status} retains and renders ${kind}`, async () => {
      const entry = { id: 'delivery1', kind: 'task_delivery', timestamp: 1, taskId: 'task1', title: 'Release app', status,
        steps: 3, durationMs: 65000, deliverables: [{ kind, artifactId: 'art1', version: 2, title: 'Release notes',
          path: '/app/notes.md', detail: 'Release deliverable', url: 'https://example.test/release' }], written: { agentId: 'codex' } };
      const { thread, ui } = await sessionUI([entry]);
      assert.equal(thread.entries.length, 1, 'The completed task must remain in the originating conversation');
      visible(ui, 'Release app'); visible(ui, '3');
      if (kind === 'file') { visible(ui, 'Release notes'); visible(ui, '/app/notes.md'); }
      await click(ui, 'Open task');
    });
  }
}

for (const [label, method] of [['Save as my workflow', 'tasks.saveWorkflow'], ['Publish to the Marketplace', 'tasks.publishWorkflow']]) {
  test(`W13 agent-written workflow ${label} targets the delivered task`, async () => {
    const { ui, calls } = await sessionUI([{ id: 'delivery1', kind: 'task_delivery', taskId: 'task1', title: 'Release app', status: 'done', steps: 2, durationMs: 1000, deliverables: [], written: { agentId: 'codex' } }]);
    await click(ui, label);
    assert.ok(calls.some(c => c[1] === method && c[2].taskId === 'task1'));
  });
}

for (const [action, method, change] of [
  ['Rename', 'tasks.update', { title: 'Release app v2' }], ['Pin', 'tasks.update', { pinned: true }],
  ['Mark unread', 'tasks.update', { unread: true }], ['Archive', 'tasks.update', { archived: true }],
  ['Cancel task', 'tasks.cancel', {}], ['Delete task', 'tasks.delete', {}],
]) {
  test(`W14 task title menu ${action} scopes mutation to the selected task`, async () => {
    const { ui, calls } = await taskUI(task({ status: action === 'Delete task' ? 'done' : 'running' }));
    await click(ui, 'More'); await click(ui, action);
    if (action === 'Rename') {
      const editor = ui.nodes().find(n => n.type === 'TextInput'); assert.ok(editor);
      editor.attrs.onChange(change.title); await click(ui, 'Save');
    }
    if (action === 'Cancel task' || action === 'Delete task') {
      assert.equal(calls.filter(c => c[1] === method).length, 0, 'Destructive action requires confirmation');
      await click(ui, action === 'Delete task' ? 'Delete' : action);
    }
    assert.ok(calls.some(c => c[1] === method && c[2].taskId === 'task1' && Object.entries(change).every(([k, v]) => c[2][k] === v)));
  });
}
