// The Connection settings page, ported from Kettu for iOS ConnectionView (RelayView.swift):
// the official-relay toggle, selectable relay nodes with live speed testing, how each
// computer is reached now, and what the relay can and cannot see.

import {
  AccountViewState, initialAccountState, localizedRegionName, RELAY_URL,
} from '@kettu/kit';
import type { HostSummary } from '@kettu/kit';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import { relayRegions, relayRowsForDisplay, RELAY_REGION_STATE_KEY, RelayRegionRow, RelayRegionSnapshot, emptyRelaySnapshot } from '../state/RelayRegionStore';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { KettuStrings } from '../theme/Strings';
import { KettuType, scaledFont } from '../theme/Typography';
import { KettuIcon } from '../components/KettuIcon';

@Component
export struct ConnectionSettings {
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: KettuStrings;

  private regionName(row: RelayRegionRow): string {
    if (row.origin === RELAY_URL && row.state !== 'own') {
      return this.strings.connMainRelay;
    }
    return localizedRegionName(row.name, row.names, this.strings.language === 'zh-CN' ? 'zh-cn' : 'en');
  }

  private inUseOrigins(): string[] {
    const origins: string[] = [];
    for (const host of this.store.hosts) {
      if (host.connection === 'relay' && host.relayOrigin !== undefined && !origins.includes(host.relayOrigin)) {
        origins.push(host.relayOrigin);
      }
    }
    return origins;
  }

  private reachLabel(host: HostSummary): string {
    if (host.connection === 'direct') {
      return this.strings.connLan;
    }
    if (host.connection === 'relay') {
      const rows = this.regions.rows.concat(this.regions.ownRows);
      for (const row of rows) {
        if (row.origin === host.relayOrigin) {
          return `${this.strings.youRelay} · ${this.regionName(row)}`;
        }
      }
      return this.strings.youRelay;
    }
    if (host.signal === 'connecting' || host.signal === 'reconnecting') {
      return this.strings.connReconnecting;
    }
    return this.strings.connectionOffline;
  }

  /** The relay summary of the settings entry row, a simplified RelayUse.title. */
  static summaryOf(account: AccountViewState, snapshot: RelayRegionSnapshot,
    hosts: HostSummary[], strings: KettuStrings): string {
    const relayed = hosts.some((host: HostSummary): boolean => host.connection === 'relay');
    if (relayed) {
      return strings.connStatusConnected;
    }
    const unreachable = hosts.some((host: HostSummary): boolean => {
      if (host.connection !== 'offline' || host.signal !== 'unreachable') {
        return false;
      }
      const relay = relayRegions.hostRelayStatus(host.id);
      return relay !== null && (relay.ownOrigin !== null ||
        (relay.usesOfficial && account.status === 'signedIn' && snapshot.relayOn));
    });
    if (unreachable) {
      return strings.connStatusUnreachable;
    }
    if (snapshot.ownRows.length === 0) {
      if (account.status !== 'signedIn') {
        return strings.youNeedsAccount;
      }
      if (!snapshot.relayOn) {
        return strings.youOff;
      }
    }
    return strings.connStatusStandby;
  }

  build() {
    Column({ space: 12 }) {
      // Official relay toggle.
      Column() {
        Column() {
          Row({ space: 12 }) {
            Stack() {
              KettuIcon({ icon: 'relay', iconSize: 20, tint: this.palette.iconInk });
            }
            .width(24);
            Column({ space: 2 }) {
              Text(this.account.status === 'signedIn' ? this.strings.connOfficialTitle : this.strings.connOfficialAccountNeeded)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1);
              Text(this.account.status === 'signedIn' ?
                (this.regions.relayOn ? this.strings.connOfficialOnNote : this.regions.ownRows.length > 0 ?
                  this.strings.connOfficialOffOwnNote : this.strings.connOfficialOffNote) :
                this.strings.connOfficialOnNote)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(2);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            if (this.account.status === 'signedIn') {
              Toggle({ type: ToggleType.Switch, isOn: this.regions.relayOn })
                .selectedColor(this.palette.switchOn)
                .onChange((on: boolean) => {
                  relayRegions.setRelayOn(on);
                });
            } else {
              Text(this.strings.youNeedsAccount)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 });
        }
        .groupCard();
        if (this.account.status !== 'signedIn') {
          Text(this.regions.ownRows.length > 0 ? this.strings.connNeedsAccountOwnFooter : this.strings.connNeedsAccountFooter)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12, top: 8 })
            .width('100%');
        }
      }
      .width('100%');

      // Relay nodes: automatic first, regions ranked in use order then by round trip.
      if ((this.account.status === 'signedIn' && this.regions.relayOn) || this.regions.ownRows.length > 0) {
        Column() {
          Row() {
            Text(this.strings.connRelayNodes)
              .fontSize(scaledFont(KettuType.section.size + 0.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .layoutWeight(1);
            Row({ space: 5 }) {
              if (this.regions.measuring) {
                LoadingProgress()
                  .width(14)
                  .height(14)
                  .color(this.palette.control);
              }
              Text(this.regions.measuring ? this.strings.connTesting : this.strings.connTestSpeeds)
                .fontSize(scaledFont(KettuType.facts.size, this.store.textSizeIndex))
                .fontColor(this.regions.measuring ? this.palette.disabled : this.palette.control);
            }
            .padding({ left: 10, right: 6, top: 4, bottom: 4 })
            .enabled(!this.regions.measuring)
            .accessibilityGroup(true)
            .accessibilityText(this.regions.measuring ? this.strings.connTesting : this.strings.connTestSpeeds)
            .onClick(() => {
              if (!this.regions.measuring) {
                void relayRegions.measureAll();
              }
            });
          }
          .width('100%')
          .padding({ left: 6, right: 6, bottom: 7 });

          Column() {
            this.AutomaticRow();
            ForEach(this.sortedOwnRows(this.regions.ownRows), (row: RelayRegionRow) => {
              this.RegionRow(row);
            }, (row: RelayRegionRow) => this.rowKey(row));
            if (this.account.status === 'signedIn' && this.regions.relayOn) {
              ForEach(relayRowsForDisplay(this.regions.rows, this.inUseOrigins().filter((origin: string): boolean =>
                !this.regions.ownRows.some((row: RelayRegionRow): boolean => row.origin === origin))), (row: RelayRegionRow) => {
                this.RegionRow(row);
              }, (row: RelayRegionRow) => this.rowKey(row));
            }
          }
          .groupCard();
        }
        .width('100%');
      }

      // Each computer and how it is reached now.
      if (this.store.hosts.length > 0) {
        Column() {
          Text(this.strings.connEachComputer)
            .fontSize(scaledFont(KettuType.section.size + 0.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 6, right: 6, bottom: 7 })
            .width('100%');
          Column() {
            ForEach(this.store.hosts, (host: HostSummary) => {
              Row({ space: 12 }) {
                Stack() {
                  KettuIcon({
                    icon: 'computer',
                    iconSize: 19,
                    tint: host.connection === 'offline' ? this.palette.ink3 : this.palette.iconInk,
                  });
                }
                .width(24);
                Text(host.name)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                Text(this.reachLabel(host))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .maxLines(1);
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 });
            }, (host: HostSummary) => this.hostKey(host));
          }
          .groupCard();
          Text(this.strings.connMoveNote)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12, top: 8 })
            .width('100%');
        }
        .width('100%');
      }

      // What the relay sees and what it never sees.
      Column() {
        Column() {
          Row() {
            this.SeerColumn(true);
            Column()
              .width(0.5)
              .height('100%')
              .backgroundColor(this.palette.line);
            this.SeerColumn(false);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);
        }
        .groupCard();
        Text(this.strings.connE2eNote)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .lineHeight(scaledFont(17, this.store.textSizeIndex))
          .fontColor(this.palette.faint)
          .textAlign(TextAlign.Center)
          .padding({ left: 12, right: 12, top: 8 })
          .width('100%');
      }
      .width('100%');
    }
    .width('100%');
  }

  private rowPreference(row: RelayRegionRow): string {
    return row.state === 'own' ? `own:${row.origin}` : `official:${row.origin === RELAY_URL ? 'main' : row.id}`;
  }

  private rowKey(row: RelayRegionRow): string {
    // ArkUI V1 keeps the ordinary-object builder closure until its ForEach key changes.
    return JSON.stringify([row, this.regions.preference, this.nodeState(row), this.strings.language]);
  }

  private hostKey(host: HostSummary): string {
    return JSON.stringify([host.id, host.name, host.connection, host.signal,
      host.relayOrigin, this.reachLabel(host), this.strings.language]);
  }

  private sortedOwnRows(rows: RelayRegionRow[]): RelayRegionRow[] {
    const states: string[] = ['inUse', 'unreachable', 'standby'];
    return rows.slice().sort((a: RelayRegionRow, b: RelayRegionRow): number =>
      states.indexOf(this.nodeState(a)) - states.indexOf(this.nodeState(b)) || a.origin.localeCompare(b.origin));
  }

  @Builder
  private AutomaticRow() {
    Row({ space: 12 }) {
      // Selection is read inside the builder bodies: a boolean computed here freezes at
      // first render in ArkUI V1 (see the reactivity-traps memory entry).
      this.Radio('auto');
      Column({ space: 1 }) {
        Text(this.strings.connAutomatic)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .maxLines(1);
        Text(this.regions.ownRows.length > 0 && this.account.status === 'signedIn' && this.regions.relayOn ?
          this.strings.connAutomaticOwnNote : this.strings.connAutomaticNote)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .onClick(() => {
      relayRegions.setPreference({ kind: 'auto' });
    });
  }

  @Builder
  private RegionRow(row: RelayRegionRow) {
    Row({ space: 12 }) {
      this.Radio(this.rowPreference(row));
      Text(this.regionName(row))
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      if (row.state === 'own') {
        Text(this.strings.connOwnRelay)
          .fontSize(scaledFont(11, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      Row({ space: 6 }) {
        Column()
          .width(8)
          .height(8)
          .borderRadius(4)
          .backgroundColor(this.nodeState(row) === 'inUse' ? this.palette.online :
            this.nodeState(row) === 'unreachable' ? this.palette.danger : this.palette.faint);
        Text(this.nodeStateLabel(row))
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(1);
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .accessibilityGroup(true)
    .accessibilityText(`${this.regionName(row)} · ${this.nodeStateLabel(row)}`)
    .onClick(() => {
      relayRegions.setPreference(row.state === 'own' ? { kind: 'own', origin: row.origin } :
        { kind: 'official', id: row.origin === RELAY_URL ? 'main' : row.id });
    });
  }

  private nodeState(row: RelayRegionRow): string {
    if (this.inUseOrigins().includes(row.origin)) {
      return 'inUse';
    }
    if (row.state === 'own' && this.store.hosts.some((host: HostSummary): boolean =>
      host.connection === 'offline' && host.signal === 'unreachable' &&
      relayRegions.hostRelayStatus(host.id)?.ownOrigin === row.origin)) {
      return 'unreachable';
    }
    return 'standby';
  }

  private nodeStateLabel(row: RelayRegionRow): string {
    const state = this.nodeState(row);
    if (state === 'unreachable') {
      return this.strings.connStatusUnreachable;
    }
    const base = state === 'inUse' ? this.strings.connInUse : this.strings.connStandby;
    return row.rtt !== null ? `${base} · ${row.rtt} ms` : base;
  }

  @Builder
  private Radio(kind: string) {
    Stack({ alignContent: Alignment.Center }) {
      Circle()
        .width(20)
        .height(20)
        .fill(this.regions.preference === kind ? this.palette.control : Color.Transparent)
        .stroke(this.palette.control)
        .strokeWidth(this.regions.preference === kind ? 0 : 1.5);
      if (this.regions.preference === kind) {
        KettuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
      }
    }
    .width(22)
    .height(22);
  }

  // One column of the privacy pair: what the relay sees, or what it never sees.
  @Builder
  private SeerColumn(sees: boolean) {
    Column({ space: 5 }) {
      Row({ space: 6 }) {
        KettuIcon({ icon: sees ? 'eye' : 'shield-check', iconSize: 15, tint: this.palette.iconInk });
        Text(sees ? this.strings.connRelaySees : this.strings.connNeverSees)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
      }
      .padding({ bottom: 3 });
      ForEach(sees ?
        [this.strings.connSeesAccount, this.strings.connSeesComputer, this.strings.connSeesWhen, this.strings.connSeesData] :
        [this.strings.connNeverSessions, this.strings.connNeverCode, this.strings.connNeverSignIns, this.strings.connNeverAnything],
        (item: string) => {
          Text(item)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');
        }, (item: string) => item);
    }
    .alignItems(HorizontalAlign.Start)
    .layoutWeight(1)
    .padding({ left: 14, right: 10, top: 12, bottom: 13 });
  }

  @Styles
  groupCard() {
    .width('100%')
    .borderRadius(15)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .clip(true)
  }
}
