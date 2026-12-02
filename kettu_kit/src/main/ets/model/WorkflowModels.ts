// Workflow task models and helpers ported from Kettu for iOS (WorkflowTypes.swift & TaskWords.swift).
// Pure ArkTS-compatible TypeScript with zero Node/DOM globals.

export type TaskStatus = 'running' | 'done' | 'dropped' | 'cancelled' | 'unknown';
export type TaskEnd = 'done' | 'dropped' | 'unknown';
export type StepState = 'not_reached' | 'waiting' | 'running' | 'needs_you' | 'error' | 'done' | 'unknown';

export interface SessionTaskRef {
  taskId: string;
  stepId: string;
  roundId: string;
}

export interface PullRequestRef {
  url: string;
  number: number;
  state?: string;
}

export interface TaskFromRef {
  sessionId: string;
}

export interface TaskStepSummary {
  id: string;
  name: string;
  state: StepState;
  rounds: number;
  agentId?: string;
  sessionId?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface TaskSummary {
  id: string;
  hostId: string;
  hostName: string;
  projectPath: string;
  projectName: string;
  title: string;
  workflowId: string;
  workflowName: string;
  status: TaskStatus;
  end?: TaskEnd;
  steps: TaskStepSummary[];
  at?: number;
  needsYou: boolean;
  error: boolean;
  running: boolean;
  branch?: string;
  worktreePath?: string;
  agents: string[];
  pinnedAt?: number;
  archivedAt?: number;
  unread: boolean;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
  from?: TaskFromRef;
}

export interface WorkflowLocale {
  name?: string;
  description?: string;
  steps?: Record<string, string>;
}

export interface WorkflowStepLite {
  id: string;
  name: string;
}

export interface WorkflowLite {
  name: string;
  description?: string;
  locales: Record<string, WorkflowLocale>;
  steps: WorkflowStepLite[];
}

export interface TaskRoundSummary {
  id: string;
  stepId: string;
  n: number;
  state: string;
  sessionId?: string;
  startedAt?: number;
  endedAt?: number;
  asking: boolean;
}

export type TaskNeedKind = 'person' | 'review' | 'asking' | 'blocked' | 'stuck' | 'end_merge' | 'unknown';

export interface TaskNeedSummary {
  kind: TaskNeedKind;
  stepId?: string;
  roundId?: string;
  sessionId?: string;
}

export interface TaskViewSummary {
  summary: TaskSummary;
  workflow?: WorkflowLite;
  rounds: TaskRoundSummary[];
  needs: TaskNeedSummary[];
  from?: TaskFromRef;
}

/** Started steps in the order they first started, matching iOS TaskSummary.startedSteps. */
export function startedTaskSteps(task: TaskSummary): TaskStepSummary[] {
  const out: TaskStepSummary[] = [];
  for (let i = 0; i < task.steps.length; i++) {
    const step = task.steps[i];
    if (step.rounds > 0 && step.startedAt !== undefined) {
      out.push(step);
    }
  }
  out.sort((a: TaskStepSummary, b: TaskStepSummary): number => {
    const aStart = a.startedAt ?? 0;
    const bStart = b.startedAt ?? 0;
    if (aStart !== bStart) {
      return aStart - bStart;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return out;
}

/** Workflow name in the active locale when TaskView carries locales, falling back to task.workflowName. */
export function workflowLocaleName(
  view: TaskViewSummary | undefined,
  task: TaskSummary,
  locale?: string
): string {
  if (view !== undefined && view.workflow !== undefined) {
    if (locale !== undefined && locale.length > 0) {
      const loc = view.workflow.locales[locale];
      if (loc !== undefined && loc.name !== undefined && loc.name.length > 0) {
        return loc.name;
      }
    }
    if (view.workflow.name.length > 0) {
      return view.workflow.name;
    }
  }
  return task.workflowName;
}

/** Step name in the active locale when TaskView carries locales, falling back to step.name. */
export function workflowStepName(
  view: TaskViewSummary | undefined,
  step: TaskStepSummary,
  locale?: string
): string {
  if (view !== undefined && view.workflow !== undefined) {
    if (locale !== undefined && locale.length > 0) {
      const loc = view.workflow.locales[locale];
      if (loc !== undefined && loc.steps !== undefined) {
        const localized = loc.steps[step.id];
        if (localized !== undefined && localized.length > 0) {
          return localized;
        }
      }
    }
    for (let i = 0; i < view.workflow.steps.length; i++) {
      if (view.workflow.steps[i].id === step.id && view.workflow.steps[i].name.length > 0) {
        return view.workflow.steps[i].name;
      }
    }
  }
  return step.name.length > 0 ? step.name : step.id;
}

/** Sum of round durations for a completed step when TaskView is available, else step.endedAt - step.startedAt. */
export function computeStepDurationMs(
  step: TaskStepSummary,
  view?: TaskViewSummary
): number | undefined {
  if (view !== undefined && view.rounds.length > 0) {
    let matched = false;
    let sum = 0;
    for (let i = 0; i < view.rounds.length; i++) {
      const round = view.rounds[i];
      if (round.stepId !== step.id) continue;
      matched = true;
      if (round.startedAt !== undefined && round.endedAt !== undefined && round.endedAt >= round.startedAt) {
        sum += round.endedAt - round.startedAt;
      }
    }
    if (matched) {
      return sum;
    }
  }
  if (step.startedAt !== undefined && step.endedAt !== undefined && step.endedAt >= step.startedAt) {
    return step.endedAt - step.startedAt;
  }
  return undefined;
}

/** Latest round recorded for a step in TaskView, if any. */
export function latestStepRound(
  stepId: string,
  view?: TaskViewSummary
): TaskRoundSummary | undefined {
  if (view === undefined) return undefined;
  for (let i = view.rounds.length - 1; i >= 0; i--) {
    if (view.rounds[i].stepId === stepId) {
      return view.rounds[i];
    }
  }
  return undefined;
}

/** Latest need recorded for a step in TaskView, if any. */
export function latestStepNeed(
  stepId: string,
  view?: TaskViewSummary
): TaskNeedSummary | undefined {
  if (view === undefined) return undefined;
  for (let i = view.needs.length - 1; i >= 0; i--) {
    if (view.needs[i].stepId === stepId) {
      return view.needs[i];
    }
  }
  return undefined;
}
