import type { X25519KeyPair } from '../crypto/Primitives';
import type { TransportDialer } from '../transport/Transport';
import type { ChannelCompression } from './Channel';
import { ChannelMessageTooLarge } from './Channel';
import { HostClosedError, HostConnection, HostUploadError, parseHostAddresses } from './HostConnection';
import type { HostRoute, LiveHostOptions, PairedHost } from './HostConnection';
import { PathTimes } from './PathTimes';
import { parseHostRelay } from './Relay';
import { parseRelayOwnMessage } from './RelayRegions';
import type { ResumeRequest } from './ProtocolTypes';
import { MAX_UPLOAD_BYTES } from './ProtocolTypes';

export type HostSignal = 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'unreachable';

export interface HostLinkCallbacks {
  onState(signal: HostSignal, reason?: string): void;
  onConnected(host: PairedHost, resumed: boolean, deviceId: string): void;
  onReceive(raw: string): void;
}

interface LinkRequest {
  message: Record<string, unknown>;
  upload?: Uint8Array;
  wire: number;
  sentOn: HostConnection | null;
  resolve(): void;
  reject(error: Error): void;
}

export class HostLink {
  private readonly dialer: TransportDialer;
  private readonly options: LiveHostOptions;
  private readonly callbacks: HostLinkCallbacks;
  private readonly compression?: ChannelCompression;
  private host: PairedHost | null = null;
  private key: X25519KeyPair | null = null;
  private connection: HostConnection | null = null;
  private sending: HostConnection | null = null;
  private resume: ResumeRequest | undefined;
  private requests: Map<number, LinkRequest> = new Map();
  private inFlight: Map<number, number> = new Map();
  private nextWire: number = 1;
  private nextUploadStream: number = 1;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attemptTimer: ReturnType<typeof setTimeout> | undefined;
  private signalTimer: ReturnType<typeof setTimeout> | undefined;
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  private resumeExpiresAt: number = 0;
  private foreground: boolean = true;
  private cellularOnly: boolean = false;
  private stopped: boolean = false;
  private welcomed: boolean = false;
  private failures: number = 0;
  private sentAccount: string | undefined;
  private refusedAccount: string | undefined;
  private readonly times: PathTimes = new PathTimes();
  private candidates: Set<HostConnection> = new Set();
  private standby: HostConnection | null = null;
  private moving: boolean = false;
  private comparing: boolean = false;
  private joining: boolean = false;
  private comparePending: boolean = false;
  private pathGeneration: number = 0;
  private compareTimer: ReturnType<typeof setTimeout> | undefined;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private lastComparison: number = 0;
  private drainingPath: string | undefined;
  signal: HostSignal = 'connecting';

  constructor(dialer: TransportDialer, options: LiveHostOptions, callbacks: HostLinkCallbacks,
    compression?: ChannelCompression) {
    this.dialer = dialer;
    this.options = options;
    this.callbacks = callbacks;
    this.compression = compression;
  }

  start(host: PairedHost, key: X25519KeyPair): void {
    this.host = host;
    this.key = key;
    this.callbacks.onState(this.signal);
    this.dial();
  }

  get carriesBytes(): boolean {
    return this.welcomed && this.connection?.carriesBytes === true;
  }

  /** A fire-and-forget channel message with no request lifecycle (e.g. `relay.prefer`).
   * Nothing is retransmitted across reconnects; the caller decides when to resend. */
  async sendControl(raw: string): Promise<void> {
    const message = JSON.parse(raw) as Record<string, unknown>;
    if (message === null || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid host message');
    if (!this.welcomed || this.connection === null || this.moving) throw new Error('offline');
    await this.connection.send(raw);
  }

  async send(raw: string, upload?: Uint8Array): Promise<void> {
    const message = JSON.parse(raw) as Record<string, unknown>;
    if (message === null || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid host request');
    const id = message.id;
    if (message.type !== 'request' || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
      this.requests.has(id)) throw new Error('Invalid host request');
    if (this.stopped || this.signal === 'offline' || this.signal === 'unreachable') throw new Error('offline');
    if (upload !== undefined && upload.length > MAX_UPLOAD_BYTES) throw new HostUploadError('An upload is at most 20 MiB');
    return new Promise<void>((resolve, reject): void => {
      this.requests.set(id, { message, upload: upload?.slice(), wire: 0, sentOn: null, resolve, reject });
      void this.flush();
    });
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (this.welcomed) {
      this.connection?.setForeground(foreground);
      this.standby?.setForeground(foreground);
      if (foreground) this.compareSoon();
    } else if (!foreground) {
      this.cancelDial();
    } else {
      this.dial();
    }
  }

  networkChanged(cellularOnly: boolean): void {
    this.cellularOnly = cellularOnly;
    if (this.welcomed) {
      this.connection?.probe();
      this.compareSoon();
    }
    else {
      this.failures = 0;
      this.cancelDial();
      this.dial();
    }
  }

  accountChanged(): void {
    if (this.stopped) return;
    if (this.belongsElsewhere()) {
      this.welcomed = false;
      this.cancelDial();
      clearTimeout(this.signalTimer);
      this.endSession();
      this.setSignal('unreachable', 'other_account');
    } else if (!this.welcomed) {
      this.failures = 0;
      this.cancelDial();
      this.setSignal('connecting');
      this.dial();
    }
  }

  relayChanged(): void {
    const host = this.host;
    if (this.welcomed && host?.route === 'relay' && host.relay !== undefined &&
      host.lastRelay !== undefined && this.options.resolveRelayEndpoints !== undefined &&
      !this.options.resolveRelayEndpoints(host.relay).includes(host.lastRelay)) {
      // A resumable session first tries to transfer its pending requests to an allowed path.
      if (this.connection?.resumeCursor !== undefined) this.compareSoon();
      else this.connection?.disconnect(new Error('Relay is no longer allowed'));
    } else if (this.welcomed) {
      this.compareSoon();
    } else if (!this.welcomed) {
      this.networkChanged(this.cellularOnly);
    }
  }

  relayRegionsChanged(): void {
    if (this.host?.route === 'relay') this.compareSoon(3000);
    else this.joinSoon(0);
  }

  relayDrained(origin: string): void {
    const path = `relay ${origin}`;
    this.times.failed(path);
    if (this.standby?.pathKey === path) {
      const standby = this.standby;
      this.standby = null;
      standby.disconnect();
      this.joinSoon(0);
    }
    const current = this.connection;
    if (!this.welcomed || current?.pathKey !== path) return;
    if (current.resumeCursor === undefined) {
      current.disconnect(new Error('Relay region is draining'));
      return;
    }
    this.drainingPath = path;
    this.compareSoon();
  }

  private belongsElsewhere(): boolean {
    const account = this.options.getAccount === undefined ? this.options.account : this.options.getAccount();
    return account !== undefined && (this.refusedAccount === account ||
      (this.host?.account !== undefined && this.host.account !== account));
  }

  retry(): void {
    if (this.welcomed) {
      this.connection?.probe();
      return;
    }
    this.stopped = false;
    this.failures = 0;
    this.cancelDial();
    this.setSignal('connecting');
    this.dial();
  }

  close(): void {
    this.stopped = true;
    this.welcomed = false;
    this.cancelDial();
    clearTimeout(this.signalTimer);
    this.endSession();
    this.failRequests('offline', false);
  }

  private dial(): void {
    const host = this.host;
    const key = this.key;
    if (host === null || key === null || this.connection !== null || this.stopped || !this.foreground) return;
    clearTimeout(this.retryTimer);
    if (this.belongsElsewhere()) {
      this.setSignal('unreachable', 'other_account');
      return;
    }
    this.sentAccount = this.options.getAccount === undefined ? this.options.account : this.options.getAccount();
    const link = this.makeConnection();
    this.connection = link;
    const relayCount = (host.relay?.urls.length ?? 0) + (host.relay?.own === undefined ? 0 : 1);
    this.attemptTimer = setTimeout((): void => link.disconnect(new Error('Connection attempt timed out')),
      10000 + Math.max(0, relayCount - 1) * 2000);
    void link.connect(host, key, {
      resume: this.resume, nextUploadStream: this.nextUploadStream, cellularOnly: this.cellularOnly,
      holdMessages: true,
    }).then((next: PairedHost): void => {
      if (this.connection === link) this.connected(link, next);
    }).catch((error: Error): void => link.disconnect(error));
  }

  private makeConnection(): HostConnection {
    const link = new HostConnection(this.dialer, this.options, {
      onReceive: (raw: string): void => {
        if (this.connection === link) this.receive(raw);
      },
      onDisconnect: (error: Error): void => {
        if (this.standby === link) {
          this.standby = null;
          this.joinSoon();
        }
        if (!this.moving) this.dropped(link, error);
      },
      onVerificationCode: (): void => {},
      onRoundTrip: (ms: number): void => {
        if (this.times.sample(link.pathKey, ms) && this.connection === link) {
          this.compareSoon(Math.max(0, this.lastComparison + 120000 - Date.now()));
        }
      },
    }, this.compression);
    return link;
  }

  private connected(link: HostConnection, next: PairedHost): void {
      this.connection = link;
      if (link.pathKey !== this.drainingPath) this.drainingPath = undefined;
      clearTimeout(this.attemptTimer);
      clearTimeout(this.resumeTimer);
      this.resumeExpiresAt = 0;
      this.failures = 0;
      this.welcomed = true;
      this.host = next;
      this.times.sample(link.pathKey, link.roundTrip);
      this.refusedAccount = undefined;
      const read = link.resumedRequest;
      if (read === undefined) {
        this.failRequests('host_restarted', true);
        this.nextWire = 1;
      } else {
        for (const request of this.requests.values()) {
          if (request.sentOn !== null) request.sentOn = request.wire <= read ? link : null;
        }
      }
      this.resume = link.resumeCursor;
      clearTimeout(this.signalTimer);
      this.setSignal('connected');
      this.callbacks.onConnected(next, read !== undefined, link.deviceId);
      link.setForeground(this.foreground);
      link.release();
      void this.flush();
      this.joinSoon(0);
  }

  private compareSoon(delay: number = 0): void {
    if (this.stopped || (!this.foreground &&
      (this.drainingPath === undefined || this.connection?.pathKey !== this.drainingPath))) return;
    if (this.comparing || this.moving || this.sending !== null) {
      this.comparePending = true;
      return;
    }
    if (delay > 0 && this.compareTimer !== undefined) return;
    clearTimeout(this.compareTimer);
    this.compareTimer = setTimeout((): void => {
      this.compareTimer = undefined;
      void this.comparePaths();
    }, delay);
  }

  private async probeRoute(host: PairedHost, routes: HostRoute[]): Promise<HostConnection | null> {
    const candidate = this.makeConnection();
    this.candidates.add(candidate);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        candidate.prepare(host, this.key as X25519KeyPair, routes),
        new Promise<void>((_resolve, reject): void => {
          timer = setTimeout((): void => reject(new Error('Path probe timed out')), 4000);
        }),
      ]);
      this.times.sample(candidate.pathKey, candidate.roundTrip);
      return candidate;
    } catch {
      if (routes.length === 1) this.times.failed(routes[0].key);
      this.candidates.delete(candidate);
      candidate.disconnect();
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async comparePaths(): Promise<void> {
    const current = this.connection;
    const host = this.host;
    const draining = current !== null && current.pathKey === this.drainingPath;
    if ((!this.foreground && !draining) || !this.welcomed || current === null || host === null || this.key === null ||
      current.resumeCursor === undefined) return;
    if (this.moving || this.comparing || this.sending !== null) {
      this.comparePending = true;
      return;
    }
    this.comparePending = false;
    this.comparing = true;
    this.lastComparison = Date.now();
    const generation = this.pathGeneration;
    const routes = current.routes(host, this.cellularOnly);
    const allowed = routes.some((route: HostRoute): boolean => route.key === current.pathKey);
    const failing = draining || !allowed;
    const preferred = (link: HostConnection): boolean => host.relay !== undefined &&
      link.pathKey.startsWith('relay ') &&
      this.options.matchesRelayPreference?.(link.pathKey.slice(6), host.relay) === true;
    const locked = !failing && preferred(current);
    const kept = this.standby;
    if (kept !== null && (!routes.some((route: HostRoute): boolean => route.key === kept.pathKey) ||
      (this.options.hasRelayPreference?.() === true && !preferred(kept)))) {
      this.standby = null;
      kept.disconnect();
    }
    const candidates = routes.filter((route: HostRoute): boolean => route.key !== current.pathKey &&
      route.key !== this.standby?.pathKey);
    const probes = candidates.filter((route: HostRoute): boolean => route.kind === 'direct')
      .map((route: HostRoute): Promise<HostConnection | null> => this.probeRoute(host, [route]));
    const relays = candidates.filter((route: HostRoute): boolean => route.kind === 'relay');
    if (relays.length > 0 && !locked && (host.route === 'relay' || this.standby === null)) {
      probes.push(this.probeRoute(host, relays));
    }
    const probed = await Promise.all(probes);
    const opened: HostConnection[] = [];
    for (const link of probed) { if (link !== null) opened.push(link); }
    if (generation === this.pathGeneration) this.comparing = false;
    if (generation !== this.pathGeneration || this.connection !== current || (!this.foreground && !draining) || this.moving ||
      this.sending !== null) {
      for (const link of opened) { this.candidates.delete(link); link.disconnect(); }
      if (this.sending !== null) this.comparePending = true;
      return;
    }
    const paths = [current].concat(opened);
    if (this.standby?.isStandby) paths.push(this.standby);
    paths.sort((a: HostConnection, b: HostConnection): number => this.times.score(a.pathKey) - this.times.score(b.pathKey));
    const best = paths.find((link: HostConnection): boolean => !failing || link !== current);
    let target = best !== undefined && this.times.shouldMove(current.pathKey, best.pathKey, failing) ? best : undefined;
    if (host.route === 'relay' && !failing && this.options.hasRelayPreference?.() === true) {
      target = paths.find((link: HostConnection): boolean => link !== current && preferred(link)) ??
        (target?.pathKey.startsWith('direct ') ? target : undefined);
    }
    for (const link of opened) {
      if (link === target) continue;
      this.candidates.delete(link);
      link.disconnect();
    }
    const moved = target !== undefined && await this.move(current, target, target === this.standby);
    if (!moved && failing && this.connection === current) {
      current.disconnect(new Error(draining ? 'Relay region is draining' : 'Path is no longer allowed'));
    }
    this.joinSoon(0);
    if (this.comparePending) this.compareSoon();
  }

  /** Requests and the old receive cursor stay frozen until a welcome decides ownership. */
  private async move(from: HostConnection, target: HostConnection, promote: boolean): Promise<boolean> {
    const resume = from.resumeCursor;
    if (this.connection !== from || this.moving || resume === undefined) {
      this.candidates.delete(target);
      target.disconnect();
      return false;
    }
    const generation = this.pathGeneration;
    this.moving = true;
    from.hold();
    this.candidates.add(target);
    if (target === this.standby) this.standby = null;
    const keep = from.supportsStandby && from.pathKey.startsWith('relay ') && target.pathKey.startsWith('direct ');
    try {
      const next = promote ? await target.promote(resume, from.nextUploadStream) : await target.connectPrepared({
        resume, nextUploadStream: from.nextUploadStream, cellularOnly: this.cellularOnly,
        standby: keep ? 'keep' : undefined, holdMessages: true,
      });
      if (generation !== this.pathGeneration || this.connection !== from) return false;
      if (target.failure !== null) throw target.failure;
      this.candidates.delete(target);
      this.moving = false;
      from.finishDownloads();
      if (keep && from.failure === null && target.resumedRequest !== undefined) {
        this.standby?.disconnect();
        this.standby = from;
        from.keepAsStandby();
      }
      this.connected(target, next);
      if (this.standby !== from) from.disconnect();
      return true;
    } catch {
      this.times.failed(target.pathKey);
      this.candidates.delete(target);
      target.disconnect();
      if (generation !== this.pathGeneration || this.connection !== from) return false;
      if (from.failure === null && from.supportsStandby) {
        try {
          const reclaimed = await from.promote(resume, from.nextUploadStream);
          if (generation !== this.pathGeneration || this.connection !== from) return false;
          if (from.failure !== null) throw from.failure;
          this.moving = false;
          this.connected(from, reclaimed);
        } catch {
          this.moving = false;
          this.dropped(from, from.failure ?? new Error('Path reclaim failed'));
        }
      } else {
        this.moving = false;
        from.release();
        if (from.failure !== null) this.dropped(from, from.failure);
        else void this.flush();
      }
      return false;
    } finally {
      if (generation !== this.pathGeneration) target.disconnect();
      if (this.comparePending) this.compareSoon();
    }
  }

  private joinSoon(delay: number = 10000): void {
    if (this.stopped || !this.foreground || this.standby !== null || this.joinTimer !== undefined) return;
    this.joinTimer = setTimeout((): void => {
      this.joinTimer = undefined;
      void this.joinStandby();
    }, delay);
  }

  private async joinStandby(): Promise<void> {
    const current = this.connection;
    const host = this.host;
    if (!this.foreground || !this.welcomed || current === null || host === null || this.key === null ||
      !current.pathKey.startsWith('direct ') || !current.supportsStandby || current.resumeCursor === undefined ||
      this.moving || this.comparing || this.joining || this.standby !== null) return;
    const routes = current.routes(host, this.cellularOnly).filter((item: HostRoute): boolean => item.kind === 'relay');
    const generation = this.pathGeneration;
    this.joining = true;
    try {
      for (const route of routes) {
        const candidate = await this.probeRoute(host, [route]);
        const active = generation === this.pathGeneration && this.connection === current &&
          this.foreground && !this.moving && this.standby === null;
        if (candidate === null) { if (!active) return; continue; }
        if (!active) {
          this.candidates.delete(candidate);
          candidate.disconnect();
          return;
        }
        try {
          await candidate.connectPrepared({ resume: current.resumeCursor, cellularOnly: this.cellularOnly, standby: 'join' });
          if (candidate.isStandby && generation === this.pathGeneration && this.connection === current && !this.moving) {
            this.standby = candidate;
            candidate.setForeground(this.foreground);
            return;
          }
        } catch {
          this.times.failed(route.key);
        } finally {
          this.candidates.delete(candidate);
          if (this.standby !== candidate) candidate.disconnect();
        }
      }
    } finally {
      if (generation === this.pathGeneration) {
        this.joining = false;
        if (routes.length > 0 && this.standby === null) this.joinSoon();
      }
    }
  }

  private cancelPaths(): void {
    this.pathGeneration++;
    this.drainingPath = undefined;
    clearTimeout(this.compareTimer);
    clearTimeout(this.joinTimer);
    this.compareTimer = undefined;
    this.joinTimer = undefined;
    this.comparePending = false;
    this.comparing = false;
    this.joining = false;
    this.moving = false;
    const standby = this.standby;
    this.standby = null;
    standby?.disconnect();
    const candidates = Array.from(this.candidates);
    this.candidates.clear();
    for (const candidate of candidates) candidate.disconnect();
  }

  private receive(raw: string): void {
    const message = JSON.parse(raw) as Record<string, unknown>;
    if ((message.type === 'response' || message.type === 'error') && typeof message.id === 'number') {
      const wireId = message.id;
      const id = this.inFlight.get(wireId);
      if (id === undefined) return;
      const request = this.requests.get(id);
      this.inFlight.delete(wireId);
      this.requests.delete(id);
      message.id = id;
      this.callbacks.onReceive(JSON.stringify(message));
      request?.resolve();
      this.connection?.setWaiting(this.requests.size > 0);
    } else {
      this.remember(message);
      this.callbacks.onReceive(raw);
    }
  }

  private remember(message: Record<string, unknown>): void {
    const host = this.host;
    if (host === null || this.connection === null) return;
    if (message.type === 'addresses') {
      host.addresses = parseHostAddresses(message.addresses);
      const address = this.connection.address;
      if (address !== undefined && !host.addresses.some((item): boolean =>
        item.host === address.host && item.port === address.port)) host.addresses.push(address);
    } else if (message.type === 'relay') {
      const relay = parseHostRelay(message.relay);
      if (message.relay !== null && relay === null) return;
      host.relay = relay ?? undefined;
      host.lastRelay = undefined;
    } else if (message.type === 'relay.own' && host.relay !== undefined) {
      const update = parseRelayOwnMessage(message);
      if (update === null) return;
      host.relay.own = update.own === null ? undefined : { url: update.own.url, pin: update.own.pin ?? undefined };
    } else {
      return;
    }
    // LiveHost's normal connected callback persists the new metadata without resetting sessions.
    this.callbacks.onConnected(host, true, this.connection.deviceId);
    this.compareSoon();
  }

  private async flush(): Promise<void> {
    const link = this.connection;
    if (!this.welcomed || link === null || this.sending === link || this.moving) return;
    this.sending = link;
    try {
      link.setWaiting(this.requests.size > 0);
      for (const [id, request] of this.requests.entries()) {
        if (this.connection !== link || this.moving) break;
        if (request.sentOn === link) continue;
        this.inFlight.delete(request.wire);
        request.wire = this.nextWire++;
        request.sentOn = link;
        this.inFlight.set(request.wire, id);
        const message: Record<string, unknown> = { ...request.message, id: request.wire };
        try {
          await link.send(JSON.stringify(message), request.upload);
        } catch (error) {
          if (this.connection !== link) break;
          if (!(error instanceof ChannelMessageTooLarge) && !(error instanceof HostUploadError)) throw error;
          this.requests.delete(id);
          this.inFlight.delete(request.wire);
          request.reject(error);
          link.setWaiting(this.requests.size > 0);
        }
      }
    } catch (error) {
      link.disconnect(error as Error);
    } finally {
      if (this.sending === link) this.sending = null;
      if (this.comparePending) this.compareSoon();
    }
  }

  private dropped(link: HostConnection, error: Error): void {
    if (this.connection !== link) return;
    const standby = this.standby;
    if (this.welcomed && standby?.isStandby && link.resumeCursor !== undefined &&
      !(error instanceof HostClosedError)) {
      this.times.failed(link.pathKey);
      this.standby = null;
      void this.move(link, standby, true);
      return;
    }
    this.cancelPaths();
    const wasOnline = this.welcomed;
    this.connection = null;
    this.welcomed = false;
    clearTimeout(this.attemptTimer);
    if (!wasOnline && this.resumeExpiresAt > 0 && Date.now() >= this.resumeExpiresAt) this.endSession();
    const reason = error instanceof HostClosedError ? error.reason : undefined;
    if (reason !== undefined && reason !== 'offline') {
      this.endSession();
      if (reason === 'other_account' && this.sentAccount !== undefined) {
        this.refusedAccount = this.sentAccount;
        clearTimeout(this.signalTimer);
        this.setSignal('unreachable', reason);
        this.failRequests('offline', false);
        return;
      }
      if (['update_client', 'update_host', 'invalid', 'removed', 'rejected', 'other_account'].includes(reason)) {
        this.stopped = true;
        clearTimeout(this.signalTimer);
        this.setSignal('unreachable', reason);
        this.failRequests('offline', false);
        return;
      }
    } else if (wasOnline) {
      this.resume = link.resumeCursor;
      this.nextUploadStream = link.nextUploadStream;
      if (this.resume === undefined) this.endSession();
      else {
        const retention = this.foreground ? 60000 : 300000;
        this.resumeExpiresAt = Date.now() + retention;
        this.resumeTimer = setTimeout((): void => {
          if (this.connection === null) this.endSession();
        }, retention);
      }
    }
    if (wasOnline) {
      this.setSignal('reconnecting', reason);
      this.signalTimer = setTimeout((): void => this.setSignal('unreachable'), 5000);
      this.dial();
    } else {
      if (reason === 'offline') {
        clearTimeout(this.signalTimer);
        this.setSignal('offline');
      } else if (this.signal !== 'reconnecting') {
        this.setSignal('unreachable', reason);
      }
      const delay = Math.min(30000, 1000 * 2 ** Math.min(this.failures++, 5));
      if (this.foreground) this.retryTimer = setTimeout((): void => this.dial(), delay);
    }
  }

  private setSignal(signal: HostSignal, reason?: string): void {
    if (this.signal === signal && reason === undefined) return;
    this.signal = signal;
    this.callbacks.onState(signal, reason);
    if (signal === 'unreachable' || signal === 'offline') {
      for (const [id, request] of this.requests.entries()) {
        if (request.sentOn !== null) continue;
        this.requests.delete(id);
        request.reject(new Error('offline'));
      }
    }
  }

  private cancelDial(): void {
    this.cancelPaths();
    clearTimeout(this.attemptTimer);
    clearTimeout(this.retryTimer);
    const link = this.connection;
    this.connection = null;
    link?.disconnect();
  }

  private endSession(): void {
    clearTimeout(this.resumeTimer);
    this.resumeExpiresAt = 0;
    this.resume = undefined;
    this.nextUploadStream = 1;
    this.failRequests('host_restarted', true);
  }

  private failRequests(reason: string, sentOnly: boolean): void {
    for (const [id, request] of this.requests.entries()) {
      if (sentOnly && request.sentOn === null) continue;
      this.requests.delete(id);
      this.inFlight.delete(request.wire);
      request.reject(new Error(reason));
    }
  }
}
