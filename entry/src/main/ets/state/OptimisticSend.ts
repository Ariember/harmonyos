import type { AttachmentRecord } from '../../../../../kettu_kit/src/main/ets/model/DomainModels';

type WireEntry = Record<string, unknown>;

export interface OptimisticReceipt {
  echoed: boolean;
}

interface OptimisticItem {
  entry: WireEntry;
  id: string;
  text: string;
  attachmentIds: string[];
  afterId: unknown;
  sentAt: number;
  receipt?: OptimisticReceipt;
}

function normalized(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

export function messageContent(text: string, attachments: AttachmentRecord[] = []): WireEntry[] {
  const content: WireEntry[] = text.trim().length > 0 ? [{ type: 'text', text }] : [];
  for (const attachment of attachments) {
    content.push({ type: 'ref', ref: { kind: 'attachment', attachment: { ...attachment } } });
  }
  return content;
}

function echoText(entry: WireEntry, ownDeviceId: string): string | undefined {
  if (entry.kind !== 'user' || entry.from != null || entry.approval === true || entry.kettu === true ||
    !Array.isArray(entry.content)) return undefined;
  const device = entry.device as WireEntry | undefined | null;
  if (ownDeviceId.length > 0 && device?.id !== ownDeviceId) return undefined;
  const parts = entry.content as WireEntry[];
  if (parts.some((part: WireEntry): boolean => part.type !== 'text' && part.type !== 'command' &&
    (part.type !== 'ref' || (part.ref as WireEntry | undefined)?.kind !== 'attachment'))) return undefined;
  return normalized(parts.filter((part: WireEntry): boolean => part.type === 'text' || part.type === 'command')
    .map((part: WireEntry): string => typeof part.text === 'string' ? part.text : '').join(''));
}

export class OptimisticSend {
  private pending: OptimisticItem[] = [];
  private renderIds: Map<unknown, string> = new Map();

  get waiting(): boolean { return this.pending.length > 0; }

  append(entries: WireEntry[], id: string, text: string, steered: boolean, at: number, receipt?: OptimisticReceipt,
    attachments: AttachmentRecord[] = []): void {
    const entry: WireEntry = { id, kind: 'user', at, content: messageContent(text, attachments), steered };
    this.pending.push({ entry, id, text: normalized(text), attachmentIds: attachments.map((item: AttachmentRecord): string => item.id),
      afterId: entries[entries.length - 1]?.id, sentAt: at, receipt });
  }

  remove(id: string): boolean {
    const index = this.pending.findIndex((item: OptimisticItem): boolean => item.id === id);
    if (index < 0) return false;
    this.pending.splice(index, 1);
    return true;
  }

  reset(): void {
    this.pending = [];
    this.renderIds.clear();
  }

  renderId(entry: WireEntry): string | undefined { return this.renderIds.get(entry.id); }

  entries(): WireEntry[] { return this.pending.map((item: OptimisticItem): WireEntry => item.entry); }

  reconcile(entries: WireEntry[], deviceId: string, added?: Set<unknown>): void {
    if (!this.waiting) return;
    const matched = new Set<unknown>();
    this.pending = this.pending.filter((item: OptimisticItem): boolean => {
      const after = added !== undefined || item.afterId === undefined ? -1 :
        entries.findIndex((entry: WireEntry): boolean => entry.id === item.afterId);
      for (let index = after + 1; index < entries.length; index++) {
        const echo = entries[index];
        if (matched.has(echo.id) || this.renderIds.has(echo.id) || (added !== undefined && !added.has(echo.id))) continue;
        if (added === undefined && after < 0 && item.afterId !== undefined &&
          (typeof echo.at !== 'number' || echo.at < item.sentAt - 60000)) continue;
        if (echoText(echo, deviceId) !== item.text) continue;
        const refs = (echo.content as WireEntry[]).filter((part: WireEntry): boolean => part.type === 'ref');
        if (refs.length !== item.attachmentIds.length || refs.some((part: WireEntry, index: number): boolean =>
          ((part.ref as WireEntry).attachment as WireEntry | undefined)?.id !== item.attachmentIds[index])) continue;
        matched.add(echo.id);
        this.renderIds.set(echo.id, item.id);
        if (item.receipt !== undefined) item.receipt.echoed = true;
        return false;
      }
      return true;
    });
  }
}
