import { rawSession } from './entries-fixture.mjs';

// Host replies follow KettuKit's TaskView/StepSummary/RoundView wire records.
export function taskRecord(sessionId = 'S') {
  const step = { id: 'review', name: 'Review step', state: 'running', rounds: 1, agentId: 'codex', sessionId,
    startedAt: 10, endedAt: null };
  const round = { id: 'round-1', stepId: step.id, n: 1, state: 'working',
    by: { agentId: 'codex', model: null, effort: null }, pickedBy: { kind: 'first' }, reason: null,
    sessionId, branch: 'task/review', queuedAt: 9, startedAt: 10, endedAt: null, outcome: null,
    note: null, document: null, sentBack: null, stuck: null, asking: sessionId !== null, merge: null };
  return { id: 'task-1', projectPath: '/mobile', title: 'Review task', workflowId: 'review', workflowName: 'Review',
    status: 'running', end: null, steps: [step], at: 1, needsYou: sessionId !== null, error: false, running: true,
    agents: ['codex'], unread: false, createdAt: 1, updatedAt: 10, text: 'Review the code', pace: 'balanced',
    workflow: { format: 1, name: 'Review', description: '', sendBackLimit: 3, steps: [{ id: 'review', name: 'Review step',
      prompt: 'Review', by: 'agent', handIn: 'note', outcomes: [{ name: 'Done', to: [], end: 'done' }],
      youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } }] }, workflowHash: 'review-v1', pins: {}, notes: [],
    rounds: [round], waiting: [], arrows: [],
    needs: sessionId ? [{ kind: 'asking', stepId: 'review', roundId: 'round-1', sessionId }] : [] };
}

export const taskSession = (id = 'S') => rawSession({ id, origin: 'task', branch: 'task/review',
  task: { taskId: 'task-1', stepId: 'review', roundId: 'round-1' } });

export function seedTask(f, hostId, sessionId = 'S') {
  const task = taskRecord(sessionId);
  f.replies.set('tasks.list', (_request, host) => host === hostId ? [task] : []);
  f.replies.set('tasks.get', (request, host) => host === hostId && request.params.taskId === task.id ? task : null);
  f.replies.set('tasks.sessions', (_request, host) => host === hostId && sessionId ? [taskSession(sessionId)] : []);
  return task;
}
