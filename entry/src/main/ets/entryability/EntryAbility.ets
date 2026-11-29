// Main Stage UIAbility for Kettu for HarmonyOS.
// Registers @kit.CryptoArchitectureKit primitives, tracks system dark mode & locale,
// and forwards incoming https://kettu.sh/pair#... pairing links into AppStorage.

import { AbilityConstant, Configuration, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { registerHarmonyCrypto } from '@kettu/kit';

export const PENDING_PAIRING_LINK_KEY = 'kettu_pending_pairing_link';
export const SYSTEM_DARK_MODE_KEY = 'kettu_system_dark_mode';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    registerHarmonyCrypto();
    this.syncColorMode(this.context.config);
    this.capturePairingUri(want);
  }

  onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    this.capturePairingUri(want);
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    this.syncColorMode(newConfig);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err && err.code) {
        return;
      }
    });
  }

  private syncColorMode(config: Configuration): void {
    const isDark = config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
    AppStorage.setOrCreate<boolean>(SYSTEM_DARK_MODE_KEY, isDark);
  }

  private capturePairingUri(want: Want): void {
    if (want.uri && want.uri.includes('/pair#')) {
      AppStorage.setOrCreate<string>(PENDING_PAIRING_LINK_KEY, want.uri);
    }
  }
}
