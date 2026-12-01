// The account's device list on the entry side: `GET /v1/hosts` across the relay
// origins merged with the account's clients, published as one snapshot the
// Hosts page and onboarding pair step read.

import { http } from '@kit.NetworkKit';
import {
  AccountComputer, AccountHost, collectAccountHosts, KnownHostRef, mergeAccountComputers,
} from '@kettu/kit';
import { accountSession } from './AccountState';
import { relayRegions } from './RelayRegionStore';

export const ACCOUNT_COMPUTERS_KEY: string = 'kettu_account_computers';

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

/** One `GET {origin}/v1/hosts` with the account's relay token. */
async function fetchHosts(origin: string, token: string): Promise<HostsResponse | null> {
  const request = http.createHttp();
  try {
    const response = await request.request(origin + '/v1/hosts', {
      method: http.RequestMethod.GET,
      header: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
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
  if (accountSession.state.status !== 'signedIn') {
    publish({ status: 'signedOut', computers: [] });
    return;
  }
  const publishNow = AppStorage.get<AccountComputersState>(ACCOUNT_COMPUTERS_KEY) ?? emptyAccountComputers();
  if (publishNow.computers.length === 0) {
    publish({ status: 'loading', computers: [] });
  }
  const relayToken = await accountSession.relayToken();
  const clients = await accountSession.clients();
  if (accountSession.state.status !== 'signedIn') {
    publish({ status: 'signedOut', computers: [] });
    return;
  }
  const origins: string[] = relayRegions.regionOrigins();
  let listed: AccountHost[] | null = null;
  if (relayToken !== null) {
    const pairedKeys = known.map((host: KnownHostRef): string => host.publicKey);
    const result = await collectAccountHosts(origins, relayToken.token, pairedKeys, fetchHosts);
    if (result.kind === 'listed') {
      listed = result.hosts;
    }
  }
  const account = accountSession.state.reading?.account.id ?? null;
  const rows = mergeAccountComputers(listed, clients ?? [], known, account);
  publish({
    status: listed === null && relayToken === null ? 'unavailable' : 'ready',
    computers: rows,
  });
}

function publish(state: AccountComputersState): void {
  AppStorage.setOrCreate<AccountComputersState>(ACCOUNT_COMPUTERS_KEY, state);
}
