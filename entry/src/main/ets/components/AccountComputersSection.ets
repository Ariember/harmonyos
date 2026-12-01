// "On your account" device rows, shared by the Computers page and onboarding's pair step:
// computers the account knows, ranked by what this device can do with them, with the
// quick-connect button that starts the discovery pairing.

import type { AccountComputer } from '@kettu/kit';
import { AccountViewState, initialAccountState } from '@kettu/kit';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import { ACCOUNT_COMPUTERS_KEY, AccountComputersState, emptyAccountComputers } from '../state/AccountComputers';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { KettuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { KettuIcon } from './KettuIcon';

@Component
export struct AccountComputersSection {
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(ACCOUNT_COMPUTERS_KEY) devices: AccountComputersState = emptyAccountComputers();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: KettuStrings;

  private platformLabel(computer: AccountComputer): string {
    if (computer.platform !== undefined && computer.platform.length > 0) {
      return computer.platform;
    }
    if (computer.client !== undefined && computer.client.os.length > 0) {
      return computer.client.os;
    }
    return '';
  }

  build() {
    Column() {
      if (this.account.status === 'signedIn' &&
        (this.devices.status === 'loading' || this.devices.status === 'unavailable' ||
          this.devices.computers.some((row: AccountComputer): boolean => row.state.kind !== 'added'))) {
        Column({ space: 8 }) {
          Text(this.strings.acctDevicesTitle)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .width('100%');

          if (this.devices.status === 'loading') {
            LoadingProgress().width(28).height(28);
          } else if (this.devices.status === 'unavailable') {
            Text(this.strings.acctUnreachable)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink2);
            Button(this.strings.retry)
              .onClick(() => { void this.store.refreshDevices(); });
          }

          Column() {
            ForEach(this.devices.computers, (computer: AccountComputer) => {
              if (computer.state.kind !== 'added') {
                Row({ space: 12 }) {
                  Stack() {
                    KettuIcon({ icon: 'computer', iconSize: 20, tint: this.palette.iconInk });
                  }
                  .width(24);
                  Column({ space: 2 }) {
                    Text(computer.name)
                      .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(this.platformLabel(computer))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  if (computer.state.kind === 'connect') {
                    Button(this.strings.acctConnect)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk)
                      .padding({ left: 14, right: 14, top: 7, bottom: 7 })
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(999)
                      .onClick(() => {
                        void this.store.pairWithComputer(computer);
                      });
                  } else {
                    Text(computer.state.kind === 'remoteOff' ? this.strings.acctRemoteOff : this.strings.acctOffline)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(2)
                      .textAlign(TextAlign.End)
                      .constraintSize({ maxWidth: '45%' });
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 11, bottom: 11 });
              }
            }, (computer: AccountComputer) => computer.id);
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%');
  }
}
