// HarmonyOS @kit.NetworkKit WebSocket and length-prefixed TCP transport adapters.

import { hilog } from '@kit.PerformanceAnalysisKit';
import { socket, webSocket } from '@kit.NetworkKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { HostClosedError } from '../protocol/HostConnection';
import { connectMessage, connectSocketPath, isRelayDrainMessage, RELAY_URL, relayRefusal, relaySocketUrl, trustedRelay } from '../protocol/Relay';
import { certificateMatchesPin, parsePinnedHttpHead, pinnedTarget, PinnedTarget } from '../protocol/RelayPin';
import { concatBytes, encodeBase64Url } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { FrameTransport, TransportDialer } from './Transport';

abstract class BufferedTransport implements FrameTransport {
  private frames: Uint8Array[] = [];
  private queuedBytes: number = 0;
  private frameHandler: ((frame: Uint8Array) => void) | null = null;
  private closeHandler: ((code: number, reason: string) => void) | null = null;
  private closedCode: number | null = null;

  abstract send(frame: Uint8Array): Promise<void>;
  abstract close(code?: number, reason?: string): void;

  onFrame(handler: (frame: Uint8Array) => void): void {
    this.frameHandler = handler;
    const frames = this.frames;
    this.frames = [];
    this.queuedBytes = 0;
    for (const frame of frames) handler(frame);
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.closeHandler = handler;
    if (this.closedCode !== null) handler(this.closedCode, 'closed');
  }

  protected received(frame: Uint8Array): void {
    if (this.closedCode !== null) return;
    if (frame.length === 0 || frame.length > 65535) {
      this.ended(1009);
      this.close();
    } else if (this.frameHandler !== null) {
      this.frameHandler(frame);
    } else {
      this.queuedBytes += frame.length;
      if (this.queuedBytes > 1024 * 1024 || this.frames.length >= 128) {
        this.ended(1009);
        this.close();
        return;
      }
      this.frames.push(frame);
    }
  }

  protected ended(code: number): void {
    if (this.closedCode !== null) return;
    this.closedCode = code;
    this.frames = [];
    this.queuedBytes = 0;
    this.closeHandler?.(code, 'closed');
  }
}

/**
 * A TLS byte stream to a certificate-pinned relay node: connects with system validation off
 * (the node is at a bare IP with a self-signed certificate, so no CA can vouch for it), then
 * verifies the leaf certificate's SPKI against the pin the signed region list carries before a
 * byte of payload is sent — the pin is the only trust anchor, as in Kettu for iOS RelayPin.
 */
class PinnedSocket {
  private readonly tls: socket.TLSSocket;
  private queue: Uint8Array = new Uint8Array(0);
  private readers: ((chunk: Uint8Array) => void)[] = [];
  private closeListeners: (() => void)[] = [];
  private closed: boolean = false;
  private failure: Error | null = null;

  private constructor(tls: socket.TLSSocket) {
    this.tls = tls;
    tls.on('message', (info: socket.SocketMessageInfo): void => {
      this.push(new Uint8Array(info.message));
    });
    tls.on('close', (): void => {
      this.die(null);
    });
    tls.on('error', (err: BusinessError): void => {
      hilog.warn(0x0000, 'Kettu', 'pinned TLS error %{public}d %{public}s', err.code ?? -1, err.message ?? '');
      this.die(new Error('pinned TLS failed'));
    });
  }

  static async connect(target: PinnedTarget, pin: string, timeoutMs: number): Promise<PinnedSocket> {
    const tls = socket.constructTLSSocketInstance();
    const stream = new PinnedSocket(tls);
    try {
      const secureOptions: socket.TLSSecureOptions = {};
      const connectOptions: socket.TLSConnectOptions = {
        address: { address: target.host, port: target.port, family: target.host.includes(':') ? 2 : 1 },
        secureOptions: secureOptions,
        // System validation is off deliberately: the node is at a bare IP with a self-signed
        // certificate, so the SPKI pin checked right after connecting is the only trust anchor.
        skipRemoteValidation: true,
        timeout: timeoutMs,
      };
      await tls.connect(connectOptions);
      // The TLS layer answered no certificate or the wrong one: nothing was sent yet, so
      // closing here leaks nothing but a TCP connection.
      const raw = await tls.getRemoteCertificate();
      const der = new Uint8Array(raw.data as ArrayBuffer);
      if (!await certificateMatchesPin(der, pin)) {
        throw new Error('pinned relay certificate mismatch');
      }
      return stream;
    } catch (error) {
      tls.close(() => {});
      const failure = error instanceof Error ? error : new Error('pinned relay connect failed');
      const detail = error as BusinessError;
      hilog.info(0x0000, 'Kettu', 'pinned connect to %{public}s failed: %{public}d %{public}s',
        target.host, detail?.code ?? -1, failure.message);
      throw failure;
    }
  }

  private push(chunk: Uint8Array): void {
    if (this.readers.length > 0) {
      const reader = this.readers.shift() as (chunk: Uint8Array) => void;
      reader(chunk);
      return;
    }
    this.queue = concatBytes([this.queue, chunk]);
  }

  private die(error: Error | null): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.failure = error ?? new Error('pinned TLS closed');
    for (const listener of this.closeListeners) {
      listener();
    }
    const readers = this.readers;
    this.readers = [];
    for (const reader of readers) {
      reader(new Uint8Array(0));
    }
  }

  onClose(listener: () => void): void {
    if (this.closed) {
      listener();
      return;
    }
    this.closeListeners.push(listener);
  }

  /** Reads more bytes, coalescing queued data; zero bytes back means the stream ended. */
  read(): Promise<Uint8Array> {
    if (this.queue.length > 0) {
      const chunk = this.queue;
      this.queue = new Uint8Array(0);
      return Promise.resolve(chunk);
    }
    if (this.closed) {
      return Promise.resolve(new Uint8Array(0));
    }
    return new Promise<Uint8Array>((resolve) => {
      this.readers.push(resolve);
    });
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.closed) {
      throw this.failure ?? new Error('pinned TLS closed');
    }
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await this.tls.send(buffer);
  }

  close(): void {
    this.die(null);
    this.tls.close(() => {});
  }
}

/** A `GET` of `path` over one pinned TLS stream; the answer's status, consuming its body. */
async function pinnedExchange(stream: PinnedSocket, target: PinnedTarget, path: string): Promise<number> {
  const text = `GET ${path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nConnection: keep-alive\r\n\r\n`;
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i);
  }
  await stream.write(out);
  let buffer = new Uint8Array(0);
  for (;;) {
    const head = parsePinnedHttpHead(buffer);
    if (head !== null) {
      while (buffer.length < head.bodyStart + head.bodyLength) {
        const more = await stream.read();
        if (more.length === 0) {
          throw new Error('pinned relay closed mid-response');
        }
        buffer = concatBytes([buffer, more]);
      }
      return head.status;
    }
    if (buffer.length > 16 * 1024) {
      throw new Error('pinned relay answer unreadable');
    }
    const more = await stream.read();
    if (more.length === 0) {
      throw new Error('pinned relay closed mid-response');
    }
    buffer = concatBytes([buffer, more]);
  }
}

/**
 * Two consecutive `GET /v1/ping` over one pinned TLS connection, the first warming it up:
 * the round trip of the second in milliseconds, or null when anything failed. Mirrors the
 * iOS RelayPin.ping cadence.
 */
export async function pinnedPing(origin: string, pin: string, timeoutMs: number): Promise<number | null> {
  const target = pinnedTarget(origin);
  if (target === null) {
    return null;
  }
  let stream: PinnedSocket | null = null;
  const timer = setTimeout((): void => {
    stream?.close();
  }, timeoutMs);
  try {
    stream = await PinnedSocket.connect(target, pin, timeoutMs);
    const warm = await pinnedExchange(stream, target, '/v1/ping');
    if (warm < 200 || warm >= 300) {
      return null;
    }
    const started = Date.now();
    const timed = await pinnedExchange(stream, target, '/v1/ping');
    if (timed < 200 || timed >= 300) {
      return null;
    }
    return Math.max(0, Date.now() - started);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    stream?.close();
  }
}

/** One WebSocket frame over the wire, opcodes of RFC 6455. */
interface WireFrame {
  opcode: number;
  final: boolean;
  payload: Uint8Array;
}

const WS_CONT = 0x0;
const WS_TEXT = 0x1;
const WS_BINARY = 0x2;
const WS_CLOSE = 0x8;
const WS_PING = 0x9;
const WS_PONG = 0xa;

interface SplitFrame {
  frame: WireFrame;
  rest: Uint8Array;
}

function readFrame(bytes: Uint8Array): SplitFrame | null {
  if (bytes.length < 2) {
    return null;
  }
  const final = (bytes[0] & 0x80) !== 0;
  const opcode = bytes[0] & 0x0f;
  const masked = (bytes[1] & 0x80) !== 0;
  let length = bytes[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (bytes.length < offset + 2) {
      return null;
    }
    length = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
  } else if (length === 127) {
    if (bytes.length < offset + 8) {
      return null;
    }
    const high = (bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
    const low = (bytes[offset + 4] << 24) | (bytes[offset + 5] << 16) | (bytes[offset + 6] << 8) | bytes[offset + 7];
    length = high * 4294967296 + (low >>> 0);
    offset += 8;
  }
  if (masked) {
    offset += 4;
  }
  if (bytes.length < offset + length) {
    return null;
  }
  let payload = bytes.slice(offset, offset + length);
  if (masked) {
    const mask = bytes.slice(offset - 4, offset);
    const unmasked = new Uint8Array(payload.length);
    for (let i = 0; i < payload.length; i++) {
      unmasked[i] = payload[i] ^ mask[i % 4];
    }
    payload = unmasked;
  }
  return { frame: { opcode, final, payload }, rest: bytes.slice(offset + length) };
}

async function writeFrame(stream: PinnedSocket, opcode: number, payload: Uint8Array): Promise<void> {
  // Clients must mask every frame.
  const mask = currentCryptoPrimitives().randomBytes(4);
  const header: number[] = [0x80 | opcode];
  if (payload.length < 126) {
    header.push(0x80 | payload.length);
  } else if (payload.length <= 0xffff) {
    header.push(0x80 | 126, (payload.length >>> 8) & 0xff, payload.length & 0xff);
  } else {
    header.push(0x80 | 127,
      0, 0, 0, 0,
      (payload.length >>> 24) & 0xff, (payload.length >>> 16) & 0xff,
      (payload.length >>> 8) & 0xff, payload.length & 0xff);
  }
  const head = new Uint8Array(header.length + 4);
  for (let i = 0; i < header.length; i++) {
    head[i] = header[i];
  }
  head.set(mask, header.length);
  const body = new Uint8Array(payload.length);
  for (let i = 0; i < payload.length; i++) {
    body[i] = payload[i] ^ mask[i % 4];
  }
  await stream.write(concatBytes([head, body]));
}

/**
 * The relay WebSocket over a pinned TLS stream: a client handshake, binary Noise frames and
 * the relay's JSON control text. Fragmented messages are reassembled; close codes map to the
 * same refusal reasons the Network Kit transport reports.
 */
class PinnedRelayTransport extends BufferedTransport {
  private readonly stream: PinnedSocket;
  private readonly target: PinnedTarget;
  private drainHandler: ((origin: string) => void) | null = null;
  private origin: string = '';
  private fragments: Uint8Array[] = [];
  private fragmentOpcode: number = 0;

  private constructor(stream: PinnedSocket, target: PinnedTarget) {
    super();
    this.stream = stream;
    this.target = target;
    stream.onClose((): void => {
      this.ended(1006);
    });
  }

  static async join(
    relayOrigin: string,
    hostId: string,
    pin: string,
    token: string | null,
    onDrain?: (origin: string) => void
  ): Promise<FrameTransport> {
    const target = pinnedTarget(relayOrigin);
    if (target === null) {
      throw new Error('pinned relay origin unreadable');
    }
    const stream = await PinnedSocket.connect(target, pin, 10000);
    const transport = new PinnedRelayTransport(stream, target);
    transport.origin = relayOrigin;
    transport.drainHandler = onDrain !== undefined ? onDrain : null;
    const path = connectSocketPath(hostId);
    try {
      await transport.handshake(relayOrigin, path);
      const joined = await transport.awaitJoin(token);
      if (!joined) {
        throw new Error('relay join refused');
      }
      void transport.pump();
      return transport;
    } catch (error) {
      stream.close();
      throw error instanceof Error ? error : new Error('pinned relay join failed');
    }
  }

  /** The WebSocket upgrade, checked for a 101; Sec-WebSocket-Accept is advisory. */
  private async handshake(origin: string, path: string): Promise<void> {
    const key = encodeBase64Url(currentCryptoPrimitives().randomBytes(16));
    const request = `GET ${path} HTTP/1.1\r\nHost: ${this.target.hostHeader}\r\nUpgrade: websocket\r\n` +
      `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Protocol: binary\r\n\r\n`;
    const out = new Uint8Array(request.length);
    for (let i = 0; i < request.length; i++) {
      out[i] = request.charCodeAt(i);
    }
    await this.stream.write(out);
    let buffer = new Uint8Array(0);
    const deadline = Date.now() + 10000;
    for (;;) {
      const head = parsePinnedHttpHead(buffer);
      if (head !== null) {
        if (head.status !== 101) {
          throw new HostClosedError(head.status === 401 || head.status === 403 ? 'forbidden' : 'unreachable');
        }
        this.leftover = buffer.slice(head.bodyStart + head.bodyLength);
        return;
      }
      if (Date.now() > deadline) {
        throw new Error('pinned relay handshake timed out');
      }
      const more = await this.stream.read();
      if (more.length === 0) {
        throw new Error('pinned relay closed during handshake');
      }
      buffer = concatBytes([buffer, more]);
      if (buffer.length > 16 * 1024) {
        throw new Error('pinned relay handshake unreadable');
      }
    }
  }

  private leftover: Uint8Array = new Uint8Array(0);

  /** Sends the connect JSON as a text frame and reads control text until `joined`. */
  private async awaitJoin(token: string | null): Promise<boolean> {
    const text = JSON.stringify(connectMessage(token));
    const encoded = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      encoded[i] = text.charCodeAt(i);
    }
    await writeFrame(this.stream, WS_TEXT, encoded);
    const deadline = Date.now() + 10000;
    let buffer = this.leftover;
    for (;;) {
      const parsed = readFrame(buffer);
      if (parsed !== null) {
        buffer = parsed.rest;
        const frame = parsed.frame;
        if (frame.opcode === WS_CLOSE) {
          const code = frame.payload.length >= 2 ? (frame.payload[0] << 8) | frame.payload[1] : 1005;
          const refusal = relayRefusal(code);
          throw refusal !== null ? new HostClosedError(refusal) : new Error(`relay closed before join (${code})`);
        }
        if (frame.opcode === WS_TEXT) {
          let body = '';
          for (let i = 0; i < frame.payload.length; i++) {
            body += String.fromCharCode(frame.payload[i]);
          }
          try {
            const value = JSON.parse(body) as Record<string, Object>;
            if (value['type'] === 'joined') {
              this.leftover = buffer;
              return true;
            }
          } catch {
            // Control text before joined that is not JSON means nothing.
          }
        }
        if (frame.opcode === WS_PING) {
          await writeFrame(this.stream, WS_PONG, frame.payload);
        }
      } else {
        if (Date.now() > deadline) {
          throw new Error('relay join timed out');
        }
        const more = await this.stream.read();
        if (more.length === 0) {
          throw new Error('relay closed before join');
        }
        buffer = concatBytes([buffer, more]);
      }
    }
  }

  /** Reads frames forever: binary Noise frames to the channel, drain text to the store. */
  private async pump(): Promise<void> {
    let buffer = this.leftover;
    for (;;) {
      let parsed = readFrame(buffer);
      while (parsed !== null) {
        buffer = parsed.rest;
        await this.handle(parsed.frame);
        parsed = readFrame(buffer);
      }
      const more = await this.stream.read();
      if (more.length === 0) {
        this.ended(1006);
        return;
      }
      buffer = concatBytes([buffer, more]);
    }
  }

  private async handle(frame: WireFrame): Promise<void> {
    if (frame.opcode === WS_CLOSE) {
      const code = frame.payload.length >= 2 ? (frame.payload[0] << 8) | frame.payload[1] : 1005;
      try {
        await writeFrame(this.stream, WS_CLOSE, frame.payload);
      } catch {
        // The peer is leaving either way.
      }
      this.ended(code);
      this.stream.close();
      return;
    }
    if (frame.opcode === WS_PING) {
      await writeFrame(this.stream, WS_PONG, frame.payload);
      return;
    }
    if (frame.opcode === WS_PONG) {
      return;
    }
    if (frame.opcode === WS_TEXT) {
      let body = '';
      for (let i = 0; i < frame.payload.length; i++) {
        body += String.fromCharCode(frame.payload[i]);
      }
      // Text frames after joining are the relay's own; only drain carries meaning.
      if (isRelayDrainMessage(body)) {
        this.drainHandler?.(this.origin);
      }
      return;
    }
    if (frame.opcode === WS_BINARY || frame.opcode === WS_CONT) {
      if (frame.opcode === WS_CONT && this.fragments.length === 0) {
        return;
      }
      if (frame.opcode !== WS_CONT) {
        this.fragments = [];
        this.fragmentOpcode = frame.opcode;
      }
      this.fragments.push(frame.payload);
      if (frame.final) {
        const whole = concatBytes(this.fragments);
        this.fragments = [];
        this.received(whole);
      }
    }
  }

  async send(frame: Uint8Array): Promise<void> {
    if (frame.length === 0 || frame.length > 65535) {
      throw new Error('Invalid Noise frame size');
    }
    await writeFrame(this.stream, WS_BINARY, frame);
  }

  close(code?: number, _reason?: string): void {
    try {
      const payload = new Uint8Array(2);
      payload[0] = ((code ?? 1000) >>> 8) & 0xff;
      payload[1] = (code ?? 1000) & 0xff;
      void writeFrame(this.stream, WS_CLOSE, payload).catch((): void => {});
    } catch {
      // Closing a broken stream needs no frame.
    }
    this.stream.close();
  }
}

class HarmonyRelayTransport extends BufferedTransport {
  private readonly ws: webSocket.WebSocket = webSocket.createWebSocket();
  private drainHandler: ((origin: string) => void) | null = null;
  private origin: string = '';

  join(
    relayOrigin: string,
    hostId: string,
    token: string | null,
    onDrain?: (origin: string) => void
  ): Promise<FrameTransport> {
    const ws = this.ws;
    const url = relaySocketUrl(relayOrigin, connectSocketPath(hostId));
    this.origin = relayOrigin;
    this.drainHandler = onDrain !== undefined ? onDrain : null;
    return new Promise<FrameTransport>((resolve, reject) => {
      let settled = false;
      const fail = (message: string, code?: number): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.close();
        // A relay that closed without joining answered, but said nothing of the host.
        const refusal = code !== undefined ? relayRefusal(code) : null;
        reject(refusal !== null ? new HostClosedError(refusal) : new Error(message));
      };
      const timer = setTimeout((): void => fail('Relay join timed out'), 10000);
      ws.on('open', () => {
        const safeToken = trustedRelay(relayOrigin, RELAY_URL) ? token : null;
        ws.send(JSON.stringify(connectMessage(safeToken))).then((sent: boolean): void => {
          if (!sent) fail('Relay connect message failed');
        }).catch((): void => fail('Relay connect message failed'));
      });
      // A second Network Kit listener for the same event can replace the first on device.
      ws.on('message', (_err, data) => {
        if (data instanceof ArrayBuffer) {
          if (settled) this.received(new Uint8Array(data));
        } else if (typeof data === 'string') {
          if (settled) {
            // Text frames after joining are the relay's own; only drain carries meaning.
            if (isRelayDrainMessage(data)) {
              this.drainHandler?.(this.origin);
            }
            return;
          }
          try {
            const parsed = JSON.parse(data) as Record<string, Object>;
            if (parsed['type'] === 'joined') {
              settled = true;
              clearTimeout(timer);
              resolve(this);
            }
          } catch {
            // Ignore non-JSON control text prior to joined.
          }
        }
      });
      ws.on('error', () => {
        this.ended(1006);
        fail('Relay connection failed');
      });
      ws.on('close', (_err, res) => {
        this.ended(res.code);
        fail(`Relay closed before join (${res.code})`, res.code);
      });
      ws.connect(url).then((connected: boolean): void => {
        if (!connected) fail('Relay connection failed');
      }).catch((): void => fail('Relay connection failed'));
    });
  }

  /** @throws If Network Kit cannot send the frame. */
  async send(frame: Uint8Array): Promise<void> {
    if (frame.length === 0 || frame.length > 65535) throw new Error('Invalid Noise frame size');
    const buffer = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength);
    if (!await this.ws.send(buffer)) throw new Error('WebSocket send failed');
  }

  close(code?: number, reason?: string): void {
    this.ws.close({ code: code ?? 1000, reason: reason ?? '' }, (err) => {
      if (err) {
        hilog.warn(0x0000, 'Kettu', 'WebSocket close failed (code %{public}d)', err.code);
      }
    });
  }
}

class HarmonyDirectTcpTransport extends BufferedTransport {
  private readonly tcp: socket.TCPSocket;
  private buffer: Uint8Array = new Uint8Array(0);

  constructor(tcp: socket.TCPSocket) {
    super();
    this.tcp = tcp;
    this.tcp.on('message', (info: socket.SocketMessageInfo) => {
      this.appendBytes(new Uint8Array(info.message));
    });
    this.tcp.on('close', () => {
      this.ended(1000);
    });
    this.tcp.on('error', (err: BusinessError): void => {
      hilog.warn(0x0000, 'Kettu', 'TCP error %{public}d %{public}s', err.code ?? -1, err.message ?? '');
      this.ended(1006);
    });
  }

  /** @throws If Network Kit cannot send the frame. */
  async send(frame: Uint8Array): Promise<void> {
    if (frame.length === 0 || frame.length > 65535) throw new Error('Invalid Noise frame size');
    // Direct TCP uses a 2-byte big-endian length prefix per Noise message.
    const framed = new Uint8Array(2 + frame.length);
    framed[0] = (frame.length >>> 8) & 0xff;
    framed[1] = frame.length & 0xff;
    framed.set(frame, 2);
    await this.tcp.send({ data: framed.buffer });
  }

  close(_code?: number, _reason?: string): void {
    this.tcp.close((err) => {
      if (err) {
        hilog.warn(0x0000, 'Kettu', 'TCP close failed (code %{public}d)', err.code);
      }
    });
  }

  private appendBytes(chunk: Uint8Array): void {
    const next = new Uint8Array(this.buffer.length + chunk.length);
    next.set(this.buffer, 0);
    next.set(chunk, this.buffer.length);
    this.buffer = next;
    while (this.buffer.length >= 2) {
      const len = (this.buffer[0] << 8) | this.buffer[1];
      if (this.buffer.length < 2 + len) {
        break;
      }
      const frame = this.buffer.slice(2, 2 + len);
      this.buffer = this.buffer.slice(2 + len);
      this.received(frame);
    }
  }
}

export class HarmonyTransportDialer implements TransportDialer {
  /** Resolves the SPKI pin of a certificate-pinned relay origin, from the verified region list. */
  pinOf: ((origin: string) => string | null) | null = null;

  /** @throws If the TCP connection cannot be established. */
  async dialDirect(host: string, port: number): Promise<FrameTransport> {
    const tcp = socket.constructTCPSocketInstance();
    const transport = new HarmonyDirectTcpTransport(tcp);
    try {
      await tcp.connect({
        address: { address: host, port, family: host.includes(':') ? 2 : 1 },
        timeout: 6000,
      });
      await tcp.setExtraOptions({ keepAlive: true, TCPNoDelay: true });
      return transport;
    } catch {
      transport.close();
      throw new Error('Direct connection failed');
    }
  }

  async dialRelay(
    relayOrigin: string,
    hostId: string,
    token: string | null,
    onDrain?: (origin: string) => void
  ): Promise<FrameTransport> {
    const pin = this.pinOf?.(relayOrigin) ?? null;
    if (pin !== null) {
      // A pinned node takes the relay token only; the access token never leaves trusted domains.
      return PinnedRelayTransport.join(relayOrigin, hostId, pin, token, onDrain);
    }
    return new HarmonyRelayTransport().join(relayOrigin, hostId, token, onDrain);
  }
}
