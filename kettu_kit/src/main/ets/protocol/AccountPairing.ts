// Pairing with a computer of the same Kettu account without a code, as the hosts define it:
// the relay lists the account's computers, the device runs Noise IK with the discovery
// prologue to the listed key, and both sides show a six-digit code built from a
// commit-then-reveal exchange. The device's user confirms the code matches, which catches a
// relay that listed a key of its own; the computer's owner adds the device, which shows
// they control it and want it.

import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import { NoiseHandshake } from '../crypto/Noise';
import type { X25519KeyPair } from '../crypto/Primitives';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { EncryptedChannel } from './Channel';
import type { ChannelMessage } from './Channel';
import { DISCOVER_PROLOGUE, pairCode, pairCommit } from './Discovery';
import type { AccountHost } from './AccountDevices';
import { HostClosedError } from './HostConnection';
import type { PairedHost } from './HostConnection';
import type { HelloMessage } from './ProtocolTypes';
import type { FrameTransport, TransportDialer } from '../transport/Transport';

/** Why pairing with a computer of the account ended without it. */
export type AccountPairingFailure =
  | 'signed_out'
  | 'wrong_account'
  | 'host_offline'
  | 'unreachable'
  | 'rejected'
  | 'busy'
  | 'cooling_down'
  | 'update_client'
  | 'update_host'
  | 'other_account'
  | 'void';

export type AccountPairingStep =
  | { kind: 'connecting' }
  /** The code both screens show; `matched` once this device's user said so. */
  | { kind: 'compare'; code: string; matched: boolean }
  | { kind: 'added'; host: PairedHost }
  | { kind: 'failed'; failure: AccountPairingFailure };

/** What the computer's closing reason means for this pairing, as the hosts word it. */
export function accountClosingFailure(reason: string): AccountPairingFailure {
  switch (reason) {
    case 'rejected': return 'rejected';
    case 'busy': return 'busy';
    case 'cooling_down': return 'cooling_down';
    case 'update_client': return 'update_client';
    case 'update_host': return 'update_host';
    case 'other_account': return 'other_account';
    case 'remote_off':
    case 'stopping':
    case 'unavailable':
      return 'host_offline';
    default:
      return 'void';
  }
}

/** The connection failed before the handshake; `failure` says why. */
export class AccountPairingUnreached extends Error {
  readonly failure: AccountPairingFailure;

  constructor(failure: AccountPairingFailure) {
    super('Account pairing never reached the host');
    this.failure = failure;
  }
}

/** Opens a connection to the computer, resolving the relay origin it went through. */
export type AccountPairingConnect = () => Promise<{ transport: FrameTransport; origin: string }>;

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** The host's nonce from its answer to the commit; null for anything else. */
export function parsePairNonce(value: unknown): Uint8Array | null {
  const rec = objectOf(value);
  if (rec === null || rec['type'] !== 'pair-nonce') {
    return null;
  }
  const nonce = rec['nonce'];
  if (typeof nonce !== 'string') {
    return null;
  }
  const decoded = decodeBase64Url(nonce);
  return decoded !== null && decoded.length === 32 ? decoded : null;
}

interface WelcomeFields {
  name: string;
  platform: string;
  version: string;
  addresses: ({ host: string; port: number })[];
  account: string | null;
}

function parsePairingWelcome(value: unknown): WelcomeFields | null {
  const rec = objectOf(value);
  const host = objectOf(rec?.['host']);
  if (rec === null || rec['type'] !== 'welcome' || host === null ||
    typeof host['name'] !== 'string' || (host['name'] as string).length === 0 ||
    typeof host['platform'] !== 'string' || typeof host['version'] !== 'string') {
    return null;
  }
  const addresses: ({ host: string; port: number })[] = [];
  const rawAddresses = rec['addresses'];
  if (Array.isArray(rawAddresses)) {
    for (const raw of rawAddresses) {
      const address = objectOf(raw);
      if (address !== null && typeof address['host'] === 'string' &&
        typeof address['port'] === 'number' && Number.isInteger(address['port']) &&
        (address['port'] as number) > 0 && (address['port'] as number) <= 65535 && addresses.length < 16) {
        addresses.push({ host: address['host'] as string, port: address['port'] as number });
      }
    }
  }
  const account = rec['account'];
  return {
    name: host['name'] as string,
    platform: host['platform'] as string,
    version: host['version'] as string,
    addresses,
    account: typeof account === 'string' ? account : null,
  };
}

/**
 * One pairing with a computer of the account: the relay joins this device to it, the
 * discovery handshake and the code's exchange follow, then the hello; the user says whether
 * the codes match and the computer's owner adds the device, after which the computer is
 * handed back as a paired host and the connection closes.
 */
export class AccountPairing {
  private readonly host: AccountHost;
  private readonly deviceKey: X25519KeyPair;
  private readonly hello: () => HelloMessage;
  private readonly connect: AccountPairingConnect;
  private readonly onStep: (step: AccountPairingStep) => void;
  private transport: FrameTransport | null = null;
  private channel: EncryptedChannel | null = null;
  private channelInflight: Promise<void> | null = null;
  private code: string | null = null;
  private matched: boolean = false;
  private done: boolean = false;
  private lastClosing: string | null = null;

  constructor(
    host: AccountHost,
    deviceKey: X25519KeyPair,
    hello: () => HelloMessage,
    connect: AccountPairingConnect,
    onStep: (step: AccountPairingStep) => void
  ) {
    this.host = host;
    this.deviceKey = deviceKey;
    this.hello = hello;
    this.connect = connect;
    this.onStep = onStep;
  }

  private step(step: AccountPairingStep): void {
    this.onStep(step);
  }

  /** Starts the pairing; resolves when it settles, one way or the other. */
  async run(): Promise<void> {
    this.step({ kind: 'connecting' });
    let opened: { transport: FrameTransport; origin: string };
    try {
      opened = await this.connect();
    } catch (error) {
      if (error instanceof AccountPairingUnreached) {
        return this.fail(error.failure);
      }
      return this.fail('unreachable');
    }
    if (this.done) {
      opened.transport.close();
      return;
    }
    const transport = opened.transport;
    this.transport = transport;
    const reader = new PairingFrameReader(transport);
    try {
      const remoteKey = decodeBase64Url(this.host.publicKey);
      if (remoteKey === null || remoteKey.length !== 32) {
        return this.fail('void');
      }
      const handshake = await NoiseHandshake.create({
        pattern: 'IK', role: 'initiator', staticKey: this.deviceKey,
        remoteStaticKey: remoteKey, prologue: DISCOVER_PROLOGUE,
      });
      await transport.send(await handshake.writeMessage());
      let reply: Uint8Array;
      try {
        reply = await reader.receive();
      } catch {
        // A computer that drops the handshake no longer lets devices find it, or is signed out.
        return this.fail('host_offline');
      }
      if (this.done) {
        return;
      }
      await handshake.readMessage(reply);
      const hash = handshake.handshakeHash;
      const channel = new EncryptedChannel(await handshake.split(), {
        write: (frame: Uint8Array): Promise<void> => transport.send(frame),
        message: (message: ChannelMessage): void => {
          // A computer that ends the request says why first, then closes the connection;
          // the reason is recorded as it decrypts so the close cannot race it away.
          if (message.kind === 'json') {
            const value = objectOf(message.value);
            if (value !== null && value['type'] === 'closing' && typeof value['reason'] === 'string') {
              this.lastClosing = value['reason'] as string;
            }
          }
          reader.deliver(message);
        },
        end: (error: Error): void => reader.end(error),
      });
      this.channel = channel;
      // Raw frames go into the channel from here on; its messages queue for `next()`.
      void (async (): Promise<void> => {
        try {
          while (!this.done) {
            const frame = await reader.receive();
            const receiving = channel.receive(frame);
            this.channelInflight = receiving;
            await receiving;
            if (this.channelInflight === receiving) {
              this.channelInflight = null;
            }
          }
        } catch {
          // A close or a channel failure already surfaced through reader.next().
        }
      })();
      const nonce = currentCryptoPrimitives().randomBytes(32);
      const commit = await pairCommit(nonce);
      await channel.send({ kind: 'json', value: { type: 'pair-commit', commit } });
      let hostNonce: Uint8Array | null = null;
      while (hostNonce === null) {
        const message = await reader.next();
        if (this.done) {
          return;
        }
        if (message.kind !== 'json') {
          continue;
        }
        const value = objectOf(message.value);
        if (value !== null && value['type'] === 'closing') {
          // A computer that ends the request says why first, then closes the connection.
          this.lastClosing = typeof value['reason'] === 'string' ? value['reason'] as string : null;
          continue;
        }
        const parsed = parsePairNonce(message.value);
        if (parsed === null) {
          return this.fail('void');
        }
        hostNonce = parsed;
      }
      await channel.send({ kind: 'json', value: { type: 'pair-reveal', nonce: encodeBase64Url(nonce) } });
      const code = await pairCode(hash, hostNonce, nonce);
      await channel.send({ kind: 'json', value: this.hello() });
      if (this.done) {
        return;
      }
      this.code = code;
      this.step({ kind: 'compare', code, matched: false });
      while (!this.done) {
        const message = await reader.next();
        if (this.done) {
          return;
        }
        if (message.kind !== 'json') {
          continue;
        }
        const value = objectOf(message.value);
        if (value !== null && value['type'] === 'closing') {
          this.lastClosing = typeof value['reason'] === 'string' ? value['reason'] as string : null;
          continue;
        }
        const welcome = parsePairingWelcome(message.value);
        if (welcome === null) {
          continue;
        }
        return this.added(welcome, opened.origin);
      }
    } catch {
      if (this.done) {
        return;
      }
      // A closing frame may still be decrypting when the close lands; wait it out so its
      // reason decides the failure instead of the bare close.
      if (this.channelInflight !== null) {
        await this.channelInflight.catch((): void => {});
      }
      this.fail(this.lastClosing !== null ? accountClosingFailure(this.lastClosing) : 'void');
    } finally {
      reader.end(new Error('Pairing ended'));
    }
  }

  /** Whether this device's user saw the same code as the computer; false ends the pairing. */
  async confirm(match: boolean): Promise<void> {
    if (this.done) {
      return;
    }
    if (!match) {
      this.fail('void');
      return;
    }
    if (this.code === null || this.matched || this.channel === null) {
      return;
    }
    this.matched = true;
    try {
      await this.channel.send({ kind: 'json', value: { type: 'pair-confirm' } });
      this.step({ kind: 'compare', code: this.code, matched: true });
    } catch {
      this.fail('unreachable');
    }
  }

  /** The sheet closed: a pairing the computer has not added ends, and its request with it. */
  cancel(): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.transport?.close();
  }

  private added(welcome: WelcomeFields, origin: string): void {
    if (this.done) {
      return;
    }
    const key = this.host.publicKey;
    const paired: PairedHost = {
      id: key, hostKey: key, name: welcome.name, platform: welcome.platform,
      version: welcome.version, route: 'relay', addresses: welcome.addresses,
      relay: { id: this.host.relayId, urls: this.host.relays.slice() },
      account: welcome.account !== null ? welcome.account : undefined,
      lastRelay: origin,
    };
    this.done = true;
    this.transport?.close();
    this.step({ kind: 'added', host: paired });
  }

  private fail(failure: AccountPairingFailure): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.transport?.close();
    this.step({ kind: 'failed', failure });
  }
}

/** Buffers channel messages so the state machine can await them one at a time. */
class PairingFrameReader {
  private queue: ChannelMessage[] = [];
  private error: Error | null = null;
  private resolve: ((message: ChannelMessage) => void) | null = null;
  private reject: ((error: Error) => void) | null = null;
  private transportResolve: ((frame: Uint8Array) => void) | null = null;
  private transportReject: ((error: Error) => void) | null = null;
  private frames: Uint8Array[] = [];

  constructor(transport: FrameTransport) {
    transport.onClose((code: number): void => {
      this.end(new Error(`Connection closed (${code})`));
    });
    transport.onFrame((frame: Uint8Array): void => {
      if (this.error !== null) {
        return;
      }
      if (this.transportResolve !== null) {
        const resolve = this.transportResolve;
        this.transportResolve = null;
        this.transportReject = null;
        resolve(frame);
      } else {
        this.frames.push(frame);
      }
    });
  }

  /** The next raw frame, for the handshake; channel messages take over after it. */
  async receive(): Promise<Uint8Array> {
    if (this.error !== null) {
      throw this.error;
    }
    const queued = this.frames.shift();
    if (queued !== undefined) {
      return queued;
    }
    return new Promise<Uint8Array>((resolve, reject): void => {
      this.transportResolve = resolve;
      this.transportReject = reject;
    });
  }

  deliver(message: ChannelMessage): void {
    // Messages keep queueing past a close: a host that ends the request says why first,
    // then closes, and the reason must survive the close.
    if (this.resolve !== null) {
      const resolve = this.resolve;
      this.resolve = null;
      this.reject = null;
      resolve(message);
    } else {
      this.queue.push(message);
    }
  }

  async next(): Promise<ChannelMessage> {
    const queued = this.queue.shift();
    if (queued !== undefined) {
      return queued;
    }
    if (this.error !== null) {
      throw this.error;
    }
    return new Promise<ChannelMessage>((resolve, reject): void => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }

  end(error: Error): void {
    if (this.error !== null) {
      return;
    }
    this.error = error;
    this.frames = [];
    const transportReject = this.transportReject;
    this.transportReject = null;
    this.transportResolve = null;
    transportReject?.(error);
    // A pending read of channel messages drains what is queued before failing.
    if (this.queue.length === 0) {
      const reject = this.reject;
      this.reject = null;
      this.resolve = null;
      reject?.(error);
    }
  }
}

export interface DialAccountHostOptions {
  /** Milliseconds the whole dial may take. */
  timeout?: number;
  /** Milliseconds before the next relay starts dialing after the previous. */
  stagger?: number;
  /** Asks the account for a relay token; `refused` forces a fresh one for the retry. */
  getRelayToken: (refused: string) => Promise<string | null>;
}

/**
 * Joins through the relays that listed the computer, in order with a stagger, racing the
 * first that joins; a token a relay refused as forbidden gets one more try with a fresh one.
 * Throws `AccountPairingUnreached` with the failure it maps to.
 */
export async function dialAccountHost(
  host: AccountHost,
  dialer: TransportDialer,
  options: DialAccountHostOptions
): Promise<{ transport: FrameTransport; origin: string }> {
  const timeout = options.timeout ?? 15000;
  const stagger = options.stagger ?? 2000;
  const token = await options.getRelayToken('');
  if (token === null) {
    throw new AccountPairingUnreached('signed_out');
  }
  const attempt = (usedToken: string): Promise<{ transport: FrameTransport; origin: string }> =>
    raceRelays(host.relays, host.relayId, usedToken, dialer, timeout, stagger);
  try {
    return await attempt(token);
  } catch (error) {
    if (!(error instanceof AccountPairingUnreached) || error.failure !== 'wrong_account') {
      throw error;
    }
  }
  // Every relay refused the token: one retry with a fresh one, as the hosts allow.
  const fresh = await options.getRelayToken(token);
  if (fresh === null) {
    throw new AccountPairingUnreached('signed_out');
  }
  if (fresh === token) {
    throw new AccountPairingUnreached('wrong_account');
  }
  return attempt(fresh);
}

async function raceRelays(
  origins: string[],
  hostId: string,
  token: string,
  dialer: TransportDialer,
  timeout: number,
  stagger: number
): Promise<{ transport: FrameTransport; origin: string }> {
  if (origins.length === 0) {
    throw new AccountPairingUnreached('unreachable');
  }
  return new Promise<{ transport: FrameTransport; origin: string }>((resolve, reject): void => {
    let settled = false;
    let remaining = 0;
    let offline = false;
    let forbidden = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (error: AccountPairingUnreached): void => {
      if (settled) {
        return;
      }
      settled = true;
      for (const timer of timers) {
        clearTimeout(timer);
      }
      reject(error);
    };
    let started = 0;
    const win = (transport: FrameTransport, origin: string): void => {
      if (settled) {
        transport.close();
        return;
      }
      settled = true;
      for (const timer of timers) {
        clearTimeout(timer);
      }
      resolve({ transport, origin });
    };
    const verdict = (): AccountPairingUnreached => {
      if (forbidden) {
        return new AccountPairingUnreached('wrong_account');
      }
      return new AccountPairingUnreached(offline ? 'host_offline' : 'unreachable');
    };
    const exhausted = (): void => {
      // Every started relay answered, and no start is still scheduled.
      if (!settled && remaining === 0 && started === origins.length) {
        finish(verdict());
      }
    };
    timers.push(setTimeout((): void => finish(verdict()), timeout));
    const start = (index: number): void => {
      if (settled || index >= origins.length) {
        return;
      }
      started = Math.max(started, index + 1);
      remaining++;
      const origin = origins[index];
      dialer.dialRelay(origin, hostId, token).then((transport: FrameTransport): void => {
        remaining--;
        win(transport, origin);
      }).catch((error: Error): void => {
        remaining--;
        if (error instanceof HostClosedError) {
          if (error.reason === 'forbidden') {
            forbidden = true;
          } else if (error.reason === 'offline') {
            offline = true;
          }
        }
        // One that failed makes way for the next at once.
        start(started);
        exhausted();
      });
    };
    start(0);
    for (let index = 1; index < origins.length; index++) {
      const at = index;
      timers.push(setTimeout((): void => start(at), stagger * index));
    }
  });
}
