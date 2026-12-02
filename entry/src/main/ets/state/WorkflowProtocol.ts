// Pure TypeScript wire decoders for Kettu workflow task RPCs and live events.
// Mirrors KettuKit/WorkflowTypes.swift and KettuKit/HostClient+Tasks.swift.

import type {
  PullRequestRef,
  SessionTaskRef,
  StepState,
  TaskEnd,
  TaskFromRef,
  TaskNeedKind,
  TaskNeedSummary,
  TaskRoundSummary,
  TaskStatus,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  WorkflowLite,
  WorkflowLocale,
  WorkflowStepLite,
} from '../../../../../kettu_kit/src/main/ets/index';

type WireObj = Record<string, unknown>;

function asObj(value: unknown): WireObj | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WireObj : undefined;
}

function asArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback: string = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function num(value: unknown, fallback: number = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseTaskStatus(value: unknown): TaskStatus {
  const s = str(value);
  if (s === 'running' || s === 'done' || s === 'dropped' || s === 'cancelled') return s;
  return 'unknown';
}

function parseTaskEnd(value: unknown): TaskEnd | undefined {
  if (value === undefined || value === null) return undefined;
  const s = str(value);
  if (s === 'done' || s === 'dropped') return s;
  return 'unknown';
}

function parseStepState(value: unknown): StepState {
  const s = str(value);
  if (s === 'not_reached' || s === 'waiting' || s === 'running' ||
    s === 'needs_you' || s === 'error' || s === 'done') {
    return s;
  }
  return 'unknown';
}

function parseNeedKind(value: unknown): TaskNeedKind {
  const s = str(value);
  if (s === 'person' || s === 'review' || s === 'asking' ||
    s === 'blocked' || s === 'stuck' || s === 'end_merge') {
    return s;
  }
  return 'unknown';
}

function projectNameFromPath(projectPath: string): string {
  return projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

export function parseSessionTaskRef(value: unknown): SessionTaskRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const taskId = str(raw.taskId);
  const stepId = str(raw.stepId);
  const roundId = str(raw.roundId);
  if (taskId.length === 0 || stepId.length === 0) return undefined;
  return { taskId, stepId, roundId };
}

export function parsePullRequestRef(value: unknown): PullRequestRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const url = str(raw.url);
  const prNumber = optNum(raw.number);
  if (url.length === 0 || prNumber === undefined) return undefined;
  const state = optStr(raw.state);
  return state !== undefined ? { url, number: Math.round(prNumber), state } : { url, number: Math.round(prNumber) };
}

function parseTaskFrom(value: unknown): TaskFromRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const sessionId = optStr(raw.sessionId);
  return sessionId !== undefined ? { sessionId } : undefined;
}

function parseTaskStepSummary(value: unknown): TaskStepSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const step: TaskStepSummary = {
    id,
    name: str(raw.name) || id,
    state: parseStepState(raw.state),
    rounds: Math.max(0, Math.round(num(raw.rounds, 0))),
  };
  const agentId = optStr(raw.agentId);
  const sessionId = optStr(raw.sessionId);
  const startedAt = optNum(raw.startedAt);
  const endedAt = optNum(raw.endedAt);
  if (agentId !== undefined) step.agentId = agentId;
  if (sessionId !== undefined) step.sessionId = sessionId;
  if (startedAt !== undefined) step.startedAt = startedAt;
  if (endedAt !== undefined) step.endedAt = endedAt;
  return step;
}

export function parseTaskSummary(value: unknown, hostId: string, hostName: string): TaskSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const projectPath = str(raw.projectPath);
  const projectName = projectNameFromPath(projectPath);
  const steps: TaskStepSummary[] = [];
  for (const item of asArr(raw.steps)) {
    const parsed = parseTaskStepSummary(item);
    if (parsed !== undefined) steps.push(parsed);
  }
  const agents: string[] = [];
  for (const item of asArr(raw.agents)) {
    const agent = str(item);
    if (agent.length > 0) agents.push(agent);
  }
  const summary: TaskSummary = {
    id,
    hostId,
    hostName,
    projectPath,
    projectName,
    title: str(raw.title) || str(raw.workflowName) || projectName || id,
    workflowId: str(raw.workflowId),
    workflowName: str(raw.workflowName),
    status: parseTaskStatus(raw.status),
    steps,
    needsYou: raw.needsYou === true,
    error: raw.error === true,
    running: raw.running === true,
    agents,
    unread: raw.unread === true,
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, 0),
  };
  const end = parseTaskEnd(raw.end);
  const at = optNum(raw.at);
  const branch = optStr(raw.branch);
  const worktreePath = optStr(raw.worktreePath);
  const pinnedAt = optNum(raw.pinnedAt);
  const archivedAt = optNum(raw.archivedAt);
  const endedAt = optNum(raw.endedAt);
  const from = parseTaskFrom(raw.from);
  if (end !== undefined) summary.end = end;
  if (at !== undefined) summary.at = Math.round(at);
  if (branch !== undefined) summary.branch = branch;
  if (worktreePath !== undefined) summary.worktreePath = worktreePath;
  if (pinnedAt !== undefined) summary.pinnedAt = pinnedAt;
  if (archivedAt !== undefined) summary.archivedAt = archivedAt;
  if (endedAt !== undefined) summary.endedAt = endedAt;
  if (from !== undefined) summary.from = from;
  return summary;
}

export function parseTaskList(value: unknown, hostId: string, hostName: string): TaskSummary[] {
  const out: TaskSummary[] = [];
  for (const item of asArr(value)) {
    const parsed = parseTaskSummary(item, hostId, hostName);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

function parseWorkflowLite(value: unknown): WorkflowLite | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const locales: Record<string, WorkflowLocale> = {};
  const rawLocales = asObj(raw.locales);
  if (rawLocales !== undefined) {
    for (const key of Object.keys(rawLocales)) {
      const loc = asObj(rawLocales[key]);
      if (loc === undefined) continue;
      const entry: WorkflowLocale = {};
      const name = optStr(loc.name);
      const description = optStr(loc.description);
      if (name !== undefined) entry.name = name;
      if (description !== undefined) entry.description = description;
      const rawSteps = asObj(loc.steps);
      if (rawSteps !== undefined) {
        const stepMap: Record<string, string> = {};
        for (const stepKey of Object.keys(rawSteps)) {
          const stepName = optStr(rawSteps[stepKey]);
          if (stepName !== undefined) stepMap[stepKey] = stepName;
        }
        entry.steps = stepMap;
      }
      locales[key] = entry;
    }
  }
  const steps: WorkflowStepLite[] = [];
  for (const item of asArr(raw.steps)) {
    const step = asObj(item);
    if (step === undefined) continue;
    const id = str(step.id);
    if (id.length === 0) continue;
    steps.push({ id, name: str(step.name) || id });
  }
  return {
    name: str(raw.name),
    description: optStr(raw.description),
    locales,
    steps,
  };
}

function parseTaskRound(value: unknown): TaskRoundSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const stepId = str(raw.stepId);
  if (id.length === 0 || stepId.length === 0) return undefined;
  const round: TaskRoundSummary = {
    id,
    stepId,
    n: Math.max(1, Math.round(num(raw.n, 1))),
    state: str(raw.state),
    asking: raw.asking === true,
  };
  const sessionId = optStr(raw.sessionId);
  const startedAt = optNum(raw.startedAt);
  const endedAt = optNum(raw.endedAt);
  if (sessionId !== undefined) round.sessionId = sessionId;
  if (startedAt !== undefined) round.startedAt = startedAt;
  if (endedAt !== undefined) round.endedAt = endedAt;
  return round;
}

function parseTaskNeed(value: unknown): TaskNeedSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const need: TaskNeedSummary = { kind: parseNeedKind(raw.kind) };
  const stepId = optStr(raw.stepId);
  const roundId = optStr(raw.roundId);
  const sessionId = optStr(raw.sessionId);
  if (stepId !== undefined) need.stepId = stepId;
  if (roundId !== undefined) need.roundId = roundId;
  if (sessionId !== undefined) need.sessionId = sessionId;
  return need;
}

export function parseTaskView(value: unknown, hostId: string, hostName: string): TaskViewSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const summary = parseTaskSummary(raw, hostId, hostName);
  if (summary === undefined) return undefined;
  const workflow = parseWorkflowLite(raw.workflow);
  const rounds: TaskRoundSummary[] = [];
  for (const item of asArr(raw.rounds)) {
    const parsed = parseTaskRound(item);
    if (parsed !== undefined) rounds.push(parsed);
  }
  const needs: TaskNeedSummary[] = [];
  for (const item of asArr(raw.needs)) {
    const parsed = parseTaskNeed(item);
    if (parsed !== undefined) needs.push(parsed);
  }
  const hasViewFields = workflow !== undefined || Array.isArray(raw.rounds) || Array.isArray(raw.needs);
  if (!hasViewFields) return undefined;
  const from = parseTaskFrom(raw.from) ?? summary.from;
  return { summary, workflow, rounds, needs, from };
}
