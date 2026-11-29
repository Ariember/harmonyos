// Multi-computer Inbox grouping and search filtering matching Kettu for iOS ("Needs you" first).

import type { SessionSummary } from './DomainModels';

export interface GroupedInbox {
  needsYou: SessionSummary[];
  running: SessionSummary[];
  recent: SessionSummary[];
  totalNeedsYou: number;
}

function compareByRecency(a: SessionSummary, b: SessionSummary): number {
  const aPinned = a.pinned === true ? 1 : 0;
  const bPinned = b.pinned === true ? 1 : 0;
  if (aPinned !== bPinned) {
    return bPinned - aPinned;
  }
  return b.updatedAt - a.updatedAt;
}

export function groupInboxSessions(
  sessions: ReadonlyArray<SessionSummary>,
  hostFilterId: string | null,
  query: string
): GroupedInbox {
  const normalizedQuery = query.trim().toLowerCase();
  const needsYou: SessionSummary[] = [];
  const running: SessionSummary[] = [];
  const recent: SessionSummary[] = [];

  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    if (hostFilterId !== null && hostFilterId.length > 0 && s.hostId !== hostFilterId) {
      continue;
    }
    if (normalizedQuery.length > 0) {
      const haystack = `${s.title} ${s.projectName} ${s.hostName} ${s.agentName} ${s.branch ?? ''}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        continue;
      }
    }
    if (s.phase === 'needs_you' || s.pendingRequestCount > 0) {
      needsYou.push(s);
    } else if (s.phase === 'running') {
      running.push(s);
    } else {
      recent.push(s);
    }
  }

  needsYou.sort(compareByRecency);
  running.sort(compareByRecency);
  recent.sort(compareByRecency);

  return {
    needsYou,
    running,
    recent,
    totalNeedsYou: needsYou.length,
  };
}
