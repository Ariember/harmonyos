// Pure state reducer for live streaming session thread patches.

import type { SessionThread, ThreadEntry } from './DomainModels';

export type ThreadPatch =
  | { type: 'entry.add'; entry: ThreadEntry }
  | { type: 'entry.appendText'; entryId: string; delta: string }
  | { type: 'entry.appendToolOutput'; entryId: string; delta: string }
  | { type: 'entry.finishStreaming'; entryId: string }
  | { type: 'permission.resolve'; requestId: string; optionId: string }
  | { type: 'question.submit'; requestId: string; selectedIds: string[]; customAnswer?: string }
  | { type: 'plan.approve'; entryId: string }
  | { type: 'queue.push'; text: string }
  | { type: 'queue.clear' };

export function applyThreadPatch(thread: SessionThread, patch: ThreadPatch): SessionThread {
  if (patch.type === 'entry.add') {
    return {
      sessionId: thread.sessionId,
      entries: [...thread.entries, patch.entry],
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'entry.appendText') {
    const entries = thread.entries.map((entry): ThreadEntry => {
      if (entry.id !== patch.entryId) {
        return entry;
      }
      return {
        ...entry,
        text: (entry.text ?? '') + patch.delta,
        streaming: true,
      };
    });
    return {
      sessionId: thread.sessionId,
      entries,
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'entry.appendToolOutput') {
    const entries = thread.entries.map((entry): ThreadEntry => {
      if (entry.id !== patch.entryId || entry.tool === undefined) {
        return entry;
      }
      return {
        ...entry,
        tool: {
          ...entry.tool,
          output: (entry.tool.output ?? '') + patch.delta,
        },
      };
    });
    return {
      sessionId: thread.sessionId,
      entries,
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'entry.finishStreaming') {
    const entries = thread.entries.map((entry): ThreadEntry => {
      if (entry.id !== patch.entryId) {
        return entry;
      }
      if (entry.tool !== undefined) {
        return {
          ...entry,
          streaming: false,
          tool: { ...entry.tool, status: 'done' },
        };
      }
      return {
        ...entry,
        streaming: false,
      };
    });
    return {
      sessionId: thread.sessionId,
      entries,
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'permission.resolve') {
    const entries = thread.entries.map((entry): ThreadEntry => {
      if (entry.permission === undefined || entry.permission.requestId !== patch.requestId) {
        return entry;
      }
      return {
        ...entry,
        permission: {
          ...entry.permission,
          resolvedOptionId: patch.optionId,
        },
      };
    });
    return {
      sessionId: thread.sessionId,
      entries,
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'question.submit') {
    const entries = thread.entries.map((entry): ThreadEntry => {
      if (entry.question === undefined || entry.question.requestId !== patch.requestId) {
        return entry;
      }
      return {
        ...entry,
        question: {
          ...entry.question,
          selectedIds: patch.selectedIds.slice(),
          customAnswer: patch.customAnswer,
          submitted: true,
        },
      };
    });
    return {
      sessionId: thread.sessionId,
      entries,
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'plan.approve') {
    const entries = thread.entries.map((entry): ThreadEntry => {
      if (entry.id !== patch.entryId) {
        return entry;
      }
      return {
        ...entry,
        planApproved: true,
      };
    });
    return {
      sessionId: thread.sessionId,
      entries,
      queuedMessages: thread.queuedMessages,
    };
  }
  if (patch.type === 'queue.push') {
    return {
      sessionId: thread.sessionId,
      entries: thread.entries,
      queuedMessages: [...thread.queuedMessages, patch.text],
    };
  }
  return {
    sessionId: thread.sessionId,
    entries: thread.entries,
    queuedMessages: [],
  };
}
