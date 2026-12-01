// Official relay region service on the entry side, mirroring iOS RelayRegionService:
// fetches and verifies the signed region list (with ETag + disk cache), speed-tests
// regions with two consecutive pings, tracks draining origins and host-reported legs,
// keeps the user's relay preference, and resolves the endpoints HostConnection dials.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { http } from '@kit.NetworkKit';
import { fileIo } from '@kit.CoreFileKit';
import {
  fastestRegions, HostLegRegion, HostRelay, ListedRegion, measureRoundTrips, parseRelayPreference,
  parseRegionCache, parseRelayRegionsMessage, parseRegionListPayload, parseSignedRegionList, rankedEndpoints,
  RegionList, RegionListCache, REGION_TIMING, regionListRegionById, REGIONS_PATH, PING_PATH,
  RelayPreference, relayPreferenceRaw, RelayRegionsMessage, RELAY_URL, serializeRegionCache,
  SignedRegionList, verifySignedRegionList,
} from '@kettu/kit';
import { pinnedPing } from '@kettu/kit';

export const RELAY_REGION_STATE_KEY: string = 'kettu_relay_region_state';

const PREFS_NAME: string = 'kettu-relay';
const KEY_RELAY_ON: string = 'relayOn';
const KEY_PREFERRED: string = 'preferredRelay';
const CACHE_FILE: string = 'relay-regions.json';

/** One official relay node as the Connection settings screen shows it. */
export interface RelayRegionRow {
  id: string;
  origin: string;
  /** The list's base name, in English. */
  name: string;
  /** Localized display names by language tag, as the list gives them. */
  names: Record<string, string>;
  state: string;
  /** Certificate-pinned nodes are listed but neither dialed nor measured yet. */
  pinned: boolean;
  /** This device's round trip in milliseconds, null before a measurement or after one failed. */
  rtt: number | null;
  /** Whether a measurement finished (distinguishes "not yet" from "failed" for display). */
  measured: boolean;
}

/** The whole relay state the UI reads, replaced as one object on every change. */
export interface RelayRegionSnapshot {
  loaded: boolean;
  measuring: boolean;
  relayOn: boolean;
  /** The preference in its stored form: `auto` or `official:<id>`. */
  preference: string;
  rows: RelayRegionRow[];
}

export function emptyRelaySnapshot(): RelayRegionSnapshot {
  return { loaded: false, measuring: false, relayOn: true, preference: 'auto', rows: [] };
}

interface MeasuredTime {
  rtt: number | null;
  at: number;
}

function sortedRowCopy(rows: RelayRegionRow[]): RelayRegionRow[] {
  return rows.map((row: RelayRegionRow): RelayRegionRow => ({
    id: row.id, origin: row.origin, name: row.name, names: row.names, state: row.state,
    pinned: row.pinned, rtt: row.rtt, measured: row.measured,
  }));
}

class RelayRegionStore {
  /** Invoked after every state publish; the app store resends `relay.prefer` on it. */
  onStateChange: (() => void) | null = null;
  private filesDir: string = '';
  private prefs: preferences.Preferences | undefined;
  private signed: SignedRegionList | null = null;
  private list: RegionList | null = null;
  private serial: number = 0;
  private etag: string | null = null;
  private times: Map<string, MeasuredTime> = new Map();
  private drainedUntil: Map<string, number> = new Map();
  private legsByHost: Map<string, HostLegRegion[]> = new Map();
  private relayTokensFeature: boolean | null = null;
  private foreground: boolean = true;
  private lastListAttempt: number = 0;
  private lastListSuccess: number = 0;
  private refreshing: Promise<void> | null = null;
  private measuringNow: boolean = false;
  relayOn: boolean = true;
  preference: RelayPreference = { kind: 'auto' };

  initialize(filesDir: string, context: common.Context): void {
    this.filesDir = filesDir;
    try {
      this.prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
      this.relayOn = this.readBool(KEY_RELAY_ON, true);
      this.preference = parseRelayPreference(this.readString(KEY_PREFERRED, 'auto'));
    } catch {
      this.prefs = undefined;
    }
    this.loadCache();
    this.publish();
    // The periodic check keeps the list fresh and re-times stale regions while foregrounded.
    const beat = (): void => {
      void this.tick();
      setTimeout(beat, 60000);
    };
    setTimeout(beat, 60000);
    void this.tick();
  }

  private readBool(key: string, fallback: boolean): boolean {
    const value = this.prefs?.getSync(key, fallback);
    return typeof value === 'boolean' ? value : fallback;
  }

  private readString(key: string, fallback: string): string {
    const value = this.prefs?.getSync(key, fallback);
    return typeof value === 'string' ? value : fallback;
  }

  private writePref(key: string, value: string | boolean): void {
    if (this.prefs === undefined) {
      return;
    }
    try {
      this.prefs.putSync(key, value);
      void this.prefs.flush().catch((): void => {});
    } catch {
      // A lost preference write only costs the change across a restart.
    }
  }

  private cachePath(): string {
    return `${this.filesDir}/${CACHE_FILE}`;
  }

  private loadCache(): void {
    if (this.filesDir.length === 0) {
      return;
    }
    try {
      if (!fileIo.accessSync(this.cachePath())) {
        return;
      }
      const cache = parseRegionCache(fileIo.readTextSync(this.cachePath()));
      if (cache === null) {
        return;
      }
      this.serial = cache.serial;
      this.etag = cache.etag;
      if (cache.signed !== null) {
        // Verification is asynchronous; the UI publishes once the cached list is proven.
        void verifySignedRegionList(cache.signed, RELAY_URL).then((list: RegionList | null): void => {
          if (list !== null && this.signed === null && list.serial >= this.serial) {
            this.signed = cache.signed;
            this.list = list;
            this.publish();
          }
        }).catch((): void => {});
      }
    } catch {
      // A corrupt cache is simply refetched.
    }
  }

  private saveCache(): void {
    if (this.filesDir.length === 0) {
      return;
    }
    try {
      const cache: RegionListCache = { version: 1, signed: this.signed, etag: this.etag, serial: this.serial };
      const file = fileIo.openSync(this.cachePath(),
        fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        fileIo.writeSync(file.fd, serializeRegionCache(cache));
      } finally {
        fileIo.closeSync(file);
      }
    } catch {
      // Losing the cache costs one refetch at the next cold start.
    }
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    if (foreground) {
      void this.tick();
    }
  }

  setRelayOn(on: boolean): void {
    this.relayOn = on;
    this.writePref(KEY_RELAY_ON, on);
    this.publish();
  }

  setPreference(preference: RelayPreference): void {
    this.preference = preference;
    this.writePref(KEY_PREFERRED, relayPreferenceRaw(preference));
    this.publish();
  }

  get preferring(): RelayPreference {
    return this.preference;
  }

  /** A relay reported it drains: try it last for a while and reread the list soon. */
  noteDrain(origin: string): void {
    this.drainedUntil.set(origin, Date.now() + REGION_TIMING.drained);
    this.lastListSuccess = 0;
  }

  /** The endpoints HostConnection dials for a host, ranked across the whole path. */
  resolveEndpoints(relay: HostRelay, signedIn: boolean): string[] {
    return rankedEndpoints({
      hostRegions: this.legsByHost.get(relay.id) ?? null,
      deviceRtt: (origin: string): number | null => this.times.get(origin)?.rtt ?? null,
      hostUrls: relay.urls,
      main: RELAY_URL,
      hasRelayToken: signedIn,
      relayTokensFeature: this.relayTokensFeature,
      isDrained: (origin: string): boolean => (this.drainedUntil.get(origin) ?? 0) > Date.now(),
      includeOfficial: this.relayOn,
      preference: this.preference,
      officialOrigin: (id: string): string | null => {
        if (id === 'main') {
          return RELAY_URL;
        }
        const list = this.list;
        if (list === null) {
          return null;
        }
        return regionListRegionById(list, id)?.origin ?? null;
      },
    });
  }

  /** The regions `relay.prefer` reports: the fastest two active ones, manual choice first. */
  preferredRegions(): string[] {
    const list = this.list;
    if (list === null) {
      return [];
    }
    const fastest = fastestRegions(list, (region: ListedRegion): number | null =>
      this.times.get(region.origin)?.rtt ?? null);
    if (this.preference.kind === 'official') {
      const id = this.preference.id;
      const chosen = regionListRegionById(list, id);
      if (chosen !== null && chosen.state === 'active' && chosen.pin === null) {
        const rest = fastest.filter((entry: string): boolean => entry !== id);
        return [id].concat(rest).slice(0, 2);
      }
    }
    return fastest;
  }

  /** The signed list this device holds, for `relay.prefer`; null before the first verified one. */
  signedList(): SignedRegionList | null {
    return this.signed;
  }

  /** The non-pin region origins of the current list plus the main relay, main first. */
  regionOrigins(): string[] {
    return this.measurableOrigins();
  }

  /** A `relay.regions` channel message of one host: adopt its list when newer, keep its legs. */
  async adoptHostRegions(relayHostId: string, raw: Object): Promise<void> {
    const message: RelayRegionsMessage | null = parseRelayRegionsMessage(raw);
    if (message === null) {
      return;
    }
    const verified = await verifySignedRegionList(message.list, RELAY_URL);
    if (verified === null) {
      return;
    }
    if (verified.serial >= this.serial) {
      const isNewer = this.signed === null || verified.serial > this.serial ||
        message.list.payload !== this.signed.payload;
      if (isNewer) {
        this.serial = verified.serial;
        this.signed = message.list;
        this.list = verified;
        this.saveCache();
        void this.measureStale();
      }
    }
    const list = this.list;
    if (list === null) {
      return;
    }
    const legs: HostLegRegion[] = [];
    for (const entry of message.regions) {
      const region = regionListRegionById(list, entry.id);
      if (region !== null) {
        legs.push({ region, hostRtt: entry.rtt });
      }
    }
    this.legsByHost.set(relayHostId, legs);
    this.publish();
  }

  /** The host's legs, exposed for tests and the settings screen. */
  hostLegs(relayHostId: string): HostLegRegion[] | null {
    return this.legsByHost.get(relayHostId) ?? null;
  }

  /** Periodic maintenance: reread the list when stale and measure what needs measuring. */
  async tick(): Promise<void> {
    if (!this.foreground) {
      return;
    }
    const now = Date.now();
    const due = now - this.lastListSuccess >= REGION_TIMING.check ||
      (this.list === null && now - this.lastListAttempt >= REGION_TIMING.retryGap);
    if (due && this.refreshing === null) {
      await this.refreshList();
    }
    await this.measureStale();
  }

  /** Rereads the signed list and the main relay's features. */
  async refreshList(): Promise<void> {
    if (this.refreshing !== null) {
      return this.refreshing;
    }
    this.refreshing = this.doRefreshList();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = null;
    }
  }

  private async doRefreshList(): Promise<void> {
    this.lastListAttempt = Date.now();
    const request = http.createHttp();
    try {
      const headers: Record<string, string> = { 'Accept': 'application/json' };
      if (this.etag !== null) {
        headers['If-None-Match'] = this.etag;
      }
      const response = await request.request(RELAY_URL + REGIONS_PATH, {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false,
        connectTimeout: 15000,
        readTimeout: 15000,
      });
      if (response.responseCode === 304) {
        this.lastListSuccess = Date.now();
      } else if (response.responseCode === 200) {
        const signed = parseSignedRegionList(JSON.parse(response.result as string));
        if (signed !== null) {
          const verified = await verifySignedRegionList(signed, RELAY_URL);
          // The serial only grows: an older or equal list is never adopted over a newer one.
          if (verified !== null && verified.serial > this.serial) {
            this.serial = verified.serial;
            this.signed = signed;
            this.list = verified;
            const header = response.header as Record<string, Object> | undefined;
            const etag = header?.['etag'];
            this.etag = typeof etag === 'string' ? etag : null;
            this.saveCache();
          }
        }
        this.lastListSuccess = Date.now();
      }
    } catch {
      // Network or parse failure: the previous list, or none, stays.
    } finally {
      request.destroy();
    }
    await this.readRelayFeatures();
    this.publish();
    await this.measureStale();
  }

  /** Whether the main relay takes relay tokens, from `GET /v1`; null before the first answer. */
  private async readRelayFeatures(): Promise<void> {
    const request = http.createHttp();
    try {
      const response = await request.request(RELAY_URL + '/v1', {
        method: http.RequestMethod.GET,
        header: { 'Accept': 'application/json' },
        expectDataType: http.HttpDataType.STRING,
        usingCache: false,
        connectTimeout: 10000,
        readTimeout: 10000,
      });
      if (response.responseCode === 200) {
        const value = JSON.parse(response.result as string) as Record<string, Object>;
        const features = value['features'];
        this.relayTokensFeature = Array.isArray(features) && features.includes('relay-tokens');
      }
    } catch {
      // Unknown stays null, which treats relay tokens as available.
    } finally {
      request.destroy();
    }
  }

  /** Measures every region whose timing is stale; failed ones retry after five minutes. */
  private async measureStale(): Promise<void> {
    if (!this.foreground || this.measuringNow) {
      return;
    }
    const now = Date.now();
    const origins = this.measurableOrigins();
    const stale = origins.filter((origin: string): boolean => {
      const measured = this.times.get(origin);
      if (measured === undefined) {
        return true;
      }
      const gap = measured.rtt === null ? REGION_TIMING.retryMeasure : REGION_TIMING.measureEvery;
      return now - measured.at >= gap;
    });
    if (stale.length > 0) {
      await this.measureOrigins(stale);
    }
  }

  /** Manual speed test: every measurable region, whatever its timing. */
  async measureAll(): Promise<void> {
    await this.measureOrigins(this.measurableOrigins());
  }

  private measurableOrigins(): string[] {
    const origins: string[] = [];
    const list = this.list;
    if (list !== null) {
      for (const region of list.regions) {
        if (!origins.includes(region.origin)) {
          origins.push(region.origin);
        }
      }
    }
    if (!origins.includes(RELAY_URL)) {
      origins.unshift(RELAY_URL);
    }
    return origins;
  }

  /** The SPKI pin of one official relay origin, or null when it is not certificate-pinned. */
  pinOf(origin: string): string | null {
    const list = this.list;
    if (list === null) {
      return null;
    }
    for (const region of list.regions) {
      if (region.origin === origin) {
        return region.pin;
      }
    }
    return null;
  }

  private async measureOrigins(origins: string[]): Promise<void> {
    if (this.measuringNow || origins.length === 0) {
      return;
    }
    this.measuringNow = true;
    this.publish();
    try {
      const results = await measureRoundTrips(origins, (origin: string): Promise<number | null> => this.ping(origin));
      const now = Date.now();
      for (const entry of results.entries()) {
        const measured: MeasuredTime = { rtt: entry[1], at: now };
        this.times.set(entry[0], measured);
      }
    } finally {
      this.measuringNow = false;
      this.publish();
    }
  }

  /** Two consecutive GETs of /v1/ping on one connection; the second one is timed. */
  private async ping(origin: string): Promise<number | null> {
    const pin = this.pinOf(origin);
    if (pin !== null) {
      // A certificate-pinned node answers no trusted CA: its ping runs over the pinned socket.
      return pinnedPing(origin, pin, REGION_TIMING.pingTimeout);
    }
    const request = http.createHttp();
    try {
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET,
        usingCache: false,
        connectTimeout: REGION_TIMING.pingTimeout,
        readTimeout: REGION_TIMING.pingTimeout,
      };
      const warm = await request.request(origin + PING_PATH, options);
      if (warm.responseCode < 200 || warm.responseCode >= 300) {
        return null;
      }
      const started = Date.now();
      const timed = await request.request(origin + PING_PATH, options);
      if (timed.responseCode < 200 || timed.responseCode >= 300) {
        return null;
      }
      return Math.max(0, Date.now() - started);
    } catch {
      return null;
    } finally {
      request.destroy();
    }
  }

  /** Publishes the whole state as one object; ArkUI V1 re-renders on the replacement. */
  private publish(): void {
    const rows: RelayRegionRow[] = [];
    const list = this.list;
    if (list !== null) {
      for (const region of list.regions) {
        rows.push(this.rowOf(region.id, region.origin, region.name, region.names, region.state, region.pin !== null));
      }
    }
    if (!rows.some((row: RelayRegionRow): boolean => row.origin === RELAY_URL)) {
      rows.unshift(this.rowOf('main', RELAY_URL, 'relay.kettu.sh', {}, 'active', false));
    }
    AppStorage.setOrCreate<RelayRegionSnapshot>(RELAY_REGION_STATE_KEY, {
      loaded: list !== null,
      measuring: this.measuringNow,
      relayOn: this.relayOn,
      preference: relayPreferenceRaw(this.preference),
      rows: sortedRowCopy(rows),
    });
    this.onStateChange?.();
  }

  private rowOf(id: string, origin: string, name: string, names: Record<string, string>,
    state: string, pinned: boolean): RelayRegionRow {
    const measured = this.times.get(origin);
    return {
      id, origin, name, names, state, pinned,
      rtt: measured?.rtt ?? null,
      measured: measured !== undefined,
    };
  }
}

export const relayRegions: RelayRegionStore = new RelayRegionStore();
