<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-horizontal-dark.svg">
    <img src="./assets/lockup-horizontal.svg" alt="Kettu" width="280">
  </picture>
  <br>
  for HarmonyOS
</h1>

<p>
  <a href="#status"><img src="https://img.shields.io/badge/platform-HarmonyOS%20NEXT%20(API%2012%2B)-2563eb?style=flat-square&labelColor=3f3f46" alt="HarmonyOS NEXT API 12+"></a>
  <a href="./docs/development.md"><img src="https://img.shields.io/badge/built%20with-ArkTS%20%7C%20ArkUI-0f766e?style=flat-square&labelColor=3f3f46" alt="Built with ArkTS and ArkUI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-71717a?style=flat-square&labelColor=3f3f46" alt="AGPL-3.0 License"></a>
</p>

<h3>Beauty is productivity.</h3>

<p>
  Native ArkTS &amp; ArkUI companion for <b>Kettu</b> — reach <b>Claude Code</b>, <b>Codex</b>,<br>
  <b>OpenCode</b>, <b>Pi</b>, and 44 more coding agents on your own computers, end-to-end encrypted.
</p>

<p>
  <a href="https://github.com/KettuAI/Kettu">Desktop App</a> ·
  <a href="https://github.com/KettuAI/ios">iOS App</a> ·
  <a href="https://github.com/KettuAI/android">Android App</a> ·
  <a href="https://www.kettu.sh">Website</a> ·
  <a href="https://www.kettu.sh/docs/">Docs</a> ·
  <a href="https://github.com/KettuAI/relay">Self-Hosted Relay</a> ·
  <a href="https://kettu.sh/discord">Discord</a> ·
  <a href="https://t.me/KettuAI">Telegram</a> ·
  <a href="https://www.kettu.sh/community/">Community</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/mobile-dark.webp">
    <img src="./assets/mobile-light.webp" width="100%" alt="Kettu mobile experience: multi-computer session inbox, inline code diff approval, and structured agent questions">
  </picture>
</p>

<a id="status"></a>

## Project Status

Kettu for HarmonyOS (`sh.kettu.harmonyos`) is an official open-source native port of [Kettu for iOS](https://github.com/KettuAI/ios), built for **HarmonyOS NEXT (API 12 / HarmonyOS 5.0+)** on the Stage model with ArkTS and ArkUI.

- **Shipped in foundation & core MVP**:
  - `@kettu/kit` HAR library: full **Noise_IK / IKpsk1** authenticated encryption, padded encrypted channel framing, v1/v2/v3 QR & link pairing codes, 6-digit single/group discovery verification codes, relay protocol parsing & signature verification, end-to-end encrypted push envelope decryption, syntax highlighting, thread patch reducer, and inbox prioritization — verified against Kettu's shared protocol test vectors.
  - Native ArkUI `entry` HAP: 1:1 port of Kettu's light & dark design palette, instant English / Simplified Chinese switching, responsive phone tabs & tablet/foldable split layout, Welcome & QR/Link Pairing flow, multi-computer Needs-You Inbox, live Session Thread with inline permission approvals / structured questions / unified code diffs, desktop-grade Composer, Hosts management, Settings, and built-in Offline Demo Mode.
- **Upcoming batches** (tracked in [docs/architecture.md](./docs/architecture.md)):
  - Batch 2: Full Bots workbench, Visual Workflows canvas, Files browser & Git Changes, interactive VT100 Terminal, and remote Device Preview.
  - Batch 3: Sandboxed ArkWeb Artifacts viewer, Routines manager, full Usage charts, HarmonyOS Push Kit integration, Service Widgets (FormExtensionAbility), and System Share Extension.

## Privacy & End-to-End Encryption

- **Local-first, zero telemetry**: Your code, sessions, files, and agent credentials stay on your own computers.
- **End-to-end encrypted transport**: `@kettu/kit` implements `Noise_IK_25519_AESGCM_SHA256` and `Noise_IKpsk1_25519_AESGCM_SHA256` over direct LAN/VPN TCP or relay WebSockets — neither the official relay nor any third party can decrypt your traffic.
- **Hardware-backed identity & optional account**: Device keys stay local via HarmonyOS HUKS / Crypto Architecture Kit, and every computer only admits a device after explicit confirmation with a 6-digit verification code. Pair directly on your own network without a Kettu account, sign in for Kettu's multi-region relays, or point to your own self-hosted [`KettuAI/relay`](https://github.com/KettuAI/relay).

## Development

Requires **DevEco Studio 5.0+** with **HarmonyOS SDK API 12+** to build and deploy `.hap` packages, and **Node.js 22+** to run the `@kettu/kit` protocol and vector test suite locally without an IDE.

```sh
# Run @kettu/kit protocol, crypto, relay, push, pairing, and reducer tests
npm test --prefix kettu_kit

# Build the HarmonyOS HAP (with DevEco Studio / HarmonyOS Command Line Tools installed)
ohpm install --all
hvigorw assembleHap
```

See [docs/development.md](./docs/development.md) for environment setup, offline demo mode, and signing notes, and [docs/architecture.md](./docs/architecture.md) for the iOS-to-HarmonyOS architecture mapping.

## Open-Source Ecosystem

| Repository                                                          | Description                                                                                    |
| :------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------- |
| [**KettuAI/Kettu**](https://github.com/KettuAI/Kettu)               | Desktop workbench (macOS, Windows, Linux), headless daemon, and web client                     |
| [**KettuAI/ios**](https://github.com/KettuAI/ios)                   | Native SwiftUI app for iPhone and iPad (iOS 18+)                                               |
| [**KettuAI/android**](https://github.com/KettuAI/android)           | Native Kotlin & Jetpack Compose app for Android (Android 8.0+)                                 |
| [**KettuAI/harmonyos**](https://github.com/KettuAI/harmonyos)       | Native ArkTS & ArkUI app for HarmonyOS NEXT (API 12+) — _this repository_                      |
| [**KettuAI/relay**](https://github.com/KettuAI/relay)               | Lightweight Go self-hosted relay server (`kettu-relay`) for end-to-end encrypted remote access |
| [**KettuAI/plugins**](https://github.com/KettuAI/plugins)           | Official sandboxed plugins published to the Kettu Marketplace (`@kettu-labs`)                  |
| [**KettuAI/workflows**](https://github.com/KettuAI/workflows)       | Official multi-agent workflow definitions for the Kettu Marketplace                            |
| [**KettuAI/themes**](https://github.com/KettuAI/themes)             | Community and official color themes catalog                                                    |

## Community & Contributing

- **Issues & PRs**: Contributions from HarmonyOS developers are warmly welcome! Open an [issue](https://github.com/KettuAI/harmonyos/issues/new) in any language.
- **Community**: Join [Discord (`kettu.sh/discord`)](https://kettu.sh/discord), the [Telegram group (`@KettuAI`)](https://t.me/KettuAI), or get the latest WeChat group QR code at [kettu.sh/community](https://www.kettu.sh/community/).
- **Security**: Report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).

## License

[AGPL-3.0](./LICENSE) (with the AppGallery distribution and HarmonyOS platform SDK exception in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION)).
