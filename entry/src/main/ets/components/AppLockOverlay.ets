// Full-screen biometric / passcode lock overlay covering the app while locked.
// Triggers HarmonyOS native @kit.UserAuthenticationKit once the launch splash clears or on tap.

import { AuthAttemptOutcome, primaryAuthKind, SecurityLockSnapshot } from '../state/SecurityLockModel';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock } from '../state/SecurityLockStore';
import { securityOutcomeMessage } from '../pages/SecuritySettings';
import type { ThemePalette } from '../theme/Palette';
import type { KettuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { FoxBadge } from './FoxMark';
import { KettuButton } from './KettuControls';
import { KettuIcon } from './KettuIcon';

@Component
export struct AppLockOverlay {
  @StorageLink(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: KettuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('onAutoPromptReady') canAutoPrompt: boolean = false;
  @State statusNote: string = '';
  private autoPrompted: boolean = false;

  aboutToAppear(): void {
    this.scheduleAutoPrompt();
  }

  onAutoPromptReady(): void {
    if (!this.canAutoPrompt) {
      this.autoPrompted = false;
      return;
    }
    this.scheduleAutoPrompt();
  }

  private scheduleAutoPrompt(): void {
    if (!this.canAutoPrompt || this.autoPrompted || !this.security.locked) {
      return;
    }
    this.autoPrompted = true;
    setTimeout((): void => {
      if (this.canAutoPrompt && this.security.locked && !this.security.authenticating) {
        this.requestUnlock();
      }
    }, 120);
  }

  private subtitle(): string {
    const kind = primaryAuthKind(this.security.capability, this.security.allowPinFallback);
    if (kind === 'face') {
      return this.strings.secLockedSubFace;
    }
    if (kind === 'fingerprint') {
      return this.strings.secLockedSubFingerprint;
    }
    if (kind === 'faceAndFingerprint') {
      return this.strings.secLockedSubBiometric;
    }
    return this.strings.secLockedSubPin;
  }

  private requestUnlock(): void {
    if (this.security.authenticating) {
      return;
    }
    this.statusNote = '';
    void securityLock.unlock(this.strings.secPromptUnlock).then((outcome: AuthAttemptOutcome): void => {
      if (outcome === 'success' || outcome === 'canceled') {
        this.statusNote = '';
        return;
      }
      this.statusNote = securityOutcomeMessage(outcome, this.strings);
    });
  }

  build() {
    Column() {
      Column({ space: 18 }) {
        Stack({ alignContent: Alignment.BottomEnd }) {
          FoxBadge({ badgeSize: 68, palette: this.palette });
          Stack({ alignContent: Alignment.Center }) {
            KettuIcon({ icon: 'lock', iconSize: 15, tint: this.palette.onFill });
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.palette.inkFill)
          .border({ width: 2.5, color: this.palette.app })
          .translate({ x: 6, y: 6 });
        }
        .margin({ bottom: 6 });

        Text(this.strings.secLockedTitle)
          .fontSize(scaledFont(22, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);

        Text(this.subtitle())
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .lineHeight(scaledFont(21, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center)
          .constraintSize({ maxWidth: 300 });

        if (this.statusNote.length > 0) {
          Text(this.statusNote)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .lineHeight(scaledFont(19, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .textAlign(TextAlign.Center)
            .constraintSize({ maxWidth: 300 })
            .padding({ top: 4 });
        }
      }
      .layoutWeight(1)
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 28, right: 28 });

      Column() {
        KettuButton({
          text: this.security.authenticating ? this.strings.secVerifying : this.strings.secUnlockButton,
          icon: 'lock',
          palette: this.palette,
          buttonStyle: 'inkFill',
          enabledState: !this.security.authenticating,
          textSizeIndex: this.textSizeIndex,
          onTap: () => {
            this.requestUnlock();
          },
        });
      }
      .width('100%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 24, right: 24, bottom: this.bottomInset + 36 });
    }
    .width('100%')
    .height('100%')
    .padding({ top: this.topInset })
    .backgroundColor(this.palette.app)
    .alignItems(HorizontalAlign.Center)
    .onClick(() => {
      // Absorb taps so underlying views never receive touches while locked.
    });
  }
}
