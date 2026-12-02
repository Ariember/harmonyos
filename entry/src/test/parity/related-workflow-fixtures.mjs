// Host payloads follow iOS WorkflowTypes.swift. Each round includes its required wire fields.
export const workflow = { format: 1, name: 'Release workflow', description: 'Build and review a release', locales: {}, sendBackLimit: 3, steps: [
  { id: 'build', name: 'Build', by: 'agent', prompt: 'Build the release', handIn: 'document', youReview: true, reviewOf: [],
    tools: { mcp: [], skills: [] }, outcomes: [{ name: 'ready', to: ['verify'] }] },
  { id: 'verify', name: 'Verify', by: 'agent', prompt: 'Verify the build', handIn: 'note', youReview: false, reviewOf: [],
    tools: { mcp: [], skills: [] }, outcomes: [{ name: 'ready', to: ['review'] }] },
  { id: 'review', name: 'Review', by: 'you', prompt: 'Approve the release', handIn: 'outcome', youReview: false, reviewOf: [],
    tools: { mcp: [], skills: [] }, outcomes: [{ name: 'ship', to: [], end: 'done' }, { name: 'revise', to: ['build'] }] },
] };

export const round = (extra = {}) => ({ id: 'round1', stepId: 'build', n: 1, state: 'working',
  sessionId: 'step1', asking: false, queuedAt: 1, pickedBy: { kind: 'first' },
  by: { agentId: 'codex', model: 'model-a', effort: null }, ...extra });

export const task = (extra = {}) => ({
  id: 'task1', title: 'Release app', projectPath: '/app', status: 'running', workflowId: 'release', workflowName: 'Release workflow',
  needsYou: false, error: false, running: true, agents: ['codex'], unread: false, createdAt: 1, updatedAt: 2,
  steps: [{ id: 'build', name: 'Build', state: 'running', rounds: 1, agentId: 'codex', sessionId: 'step1' },
    { id: 'verify', name: 'Verify', state: 'not_reached', rounds: 0 },
    { id: 'review', name: 'Review', state: 'not_reached', rounds: 0 }],
  workflow, workflowHash: 'a'.repeat(64), text: 'Ship the release', pace: 'thorough', pins: {},
  notes: [], waiting: [], arrows: [], needs: [], rounds: [round()], ...extra,
});
