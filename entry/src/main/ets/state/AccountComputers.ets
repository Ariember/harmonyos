// The account's device list on the entry side: the main relay's `GET /v1/hosts`
// merged with the account's clients, published as one snapshot the
// Hosts page and onboarding pair step read.

import { http } from '@kit.NetworkKit';
import {
  AccountComputer, AccountHost, collectAccountHosts, KnownHostRef, mergeAccountComputers, RELAY_URL,
} from '@kettu/kit';
import { accountSession } from './AccountState';
import { relayRegions } from './RelayRegionStore';

export const ACCOUNT_COMPUTERS_KEY: string = 'kettu_account_computers';
let refreshGeneration: number = 0;
let publishedAccount: string | undefined;
let publishedSession: number | undefined;

export interface AccountComputersState {
  /** loading: never asked or asking now; ready: merged rows are current;
   * unavailable: the relay did not answer; signedOut: no valid sign-in. */
  status: 'loading' | 'ready' | 'unavailable' | 'signedOut';
  computers: AccountComputer[];
}

export function emptyAccountComputers(): AccountComputersState {
  return { status: 'loading', computers: [] };
}

interface HostsResponse {
  status: number;
  body: string;
}

/** Account access credentials are accepted only by the fixed main relay. */
async function fetchHosts(origin: string, token: string): Promise<HostsResponse | null> {
  if (origin !== RELAY_URL) {
    return null;
  }
  const request = http.createHttp();
  try {
    const response = await request.request(origin + '/v1/hosts', {
      method: http.RequestMethod.GET,
      header: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      maxRedirects: 0,
      maxLimit: 64 * 1024,
      connectTimeout: 10000,
      readTimeout: 10000,
    });
    const result: HostsResponse = { status: response.responseCode, body: response.result as string };
    return result;
  } catch {
    return null;
  } finally {
    request.destroy();
  }
}

/** Refreshes and publishes the account's computers. `known` are this device's paired
 * hosts for the merge; a refresh without a token is unavailable rather than signed out
 * when the account is still signed in. */
export async function refreshAccountComputers(known: KnownHostRef[]): Promise<void> {
  const generation = ++refreshGeneration;
  const session = accountSession.sessionGeneration;
  const account = accountSession.state.reading?.account.id;
  if (accountSession.state.status !== 'signedIn' || account === undefined) {
    publishedAccount = undefined;
    publishedSession = undefined;
    publish({ status: 'signedOut', computers: [] });
    return;
  }
  const current = (): boolean => generation === refreshGeneration && session === accountSession.sessionGeneration &&
    accountSession.state.status === 'signedIn' && accountSession.state.reading?.account.id === account;
  const publishNow = publishedAccount === account && publishedSession === session
    ? AppStorage.get<AccountComputersState>(ACCOUNT_COMPUTERS_KEY) ?? emptyAccountComputers()
    : emptyAccountComputers();
  publishedAccount = account;
  publishedSession = session;
  if (publishNow.computers.length === 0) {
    publish({ status: 'loading', computers: [] });
  }
  const clientsReading = accountSession.clients();
  const credential = relayRegions.relayOn
    ? await relayRegions.mainCredential() : null;
  const clients = await clientsReading;
  if (!current()) return;
  let listed: AccountHost[] | null = null;
  if (credential !== null && relayRegions.relayOn) {
    // The main relay lists account computers, including paired ones, as on iOS.
    let result = await collectAccountHosts([RELAY_URL], credential, [], fetchHosts);
    if (result.kind === 'signedOut' && current() && relayRegions.relayOn) {
      const renewed = await relayRegions.mainCredential(credential);
      if (!current()) return;
      if (renewed !== null && renewed !== credential && relayRegions.relayOn) {
        result = await collectAccountHosts([RELAY_URL], renewed, [], fetchHosts);
      }
    }
    if (result.kind === 'listed') {
      listed = result.hosts;
    }
  }
  if (!current()) return;
  if (!relayRegions.relayOn) listed = null;
  const rows = clients === null ? publishNow.computers : mergeAccountComputers(listed, clients, known, account);
  publish({
    status: listed === null || clients === null ? 'unavailable' : 'ready',
    computers: rows,
  });
}

function publish(state: AccountComputersState): void {
  AppStorage.setOrCreate<AccountComputersState>(ACCOUNT_COMPUTERS_KEY, state);
}
