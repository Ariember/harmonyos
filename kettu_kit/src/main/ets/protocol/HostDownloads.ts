import { encodeBase64Url } from '../crypto/BaseEncoding';
import { MAX_CHANNEL_MESSAGE } from './Channel';

interface Download {
  request: number;
  result: Record<string, unknown>;
  bytes: Uint8Array;
  offset: number;
}

// artifacts.file returns its byte count and an even stream id before the bytes arrive.
export class HostDownloads {
  private active = new Map<number, Download>();
  private allocated: number = 0;

  private readonly deliver: (raw: string) => void;
  private readonly cancel: (stream: number) => void;

  constructor(deliver: (raw: string) => void, cancel: (stream: number) => void) {
    this.deliver = deliver;
    this.cancel = cancel;
  }

  begin(request: number, stream: number, size: number, result: Record<string, unknown>): void {
    if (!Number.isSafeInteger(stream) || stream <= 0 || stream > 0xffffffff || stream % 2 !== 0 ||
      this.active.has(stream)) throw new Error('Invalid download stream');
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_CHANNEL_MESSAGE - this.allocated) {
      this.cancel(stream);
      this.fail(request);
      return;
    }
    this.allocated += size;
    this.active.set(stream, { request, result, bytes: new Uint8Array(size), offset: 0 });
  }

  append(stream: number, data: Uint8Array): void {
    const item = this.active.get(stream);
    if (!item) return; // A cancelled stream can still have bytes in transit.
    if (data.length > item.bytes.length - item.offset) {
      this.cancel(stream);
      this.end(stream, false);
      return;
    }
    item.bytes.set(data, item.offset);
    item.offset += data.length;
  }

  end(stream: number, complete: boolean): void {
    const item = this.active.get(stream);
    if (!item) return;
    this.active.delete(stream);
    this.allocated -= item.bytes.length;
    if (!complete || item.offset !== item.bytes.length) this.fail(item.request);
    else {
      item.result.bytes = encodeBase64Url(item.bytes);
      this.deliver(JSON.stringify({ type: 'response', id: item.request, result: item.result }));
    }
  }

  close(): void {
    for (const stream of this.active.keys()) this.end(stream, false);
  }

  private fail(id: number): void {
    this.deliver(JSON.stringify({ type: 'error', id, error: { code: 'download', message: 'File download failed' } }));
  }
}
