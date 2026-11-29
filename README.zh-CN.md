<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-horizontal-dark.svg">
    <img src="./assets/lockup-horizontal.svg" alt="Kettu" width="280">
  </picture>
  <br>
  HarmonyOS 鸿蒙客户端
</h1>

<p>
  <a href="#当前进度"><img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-HarmonyOS%20NEXT%20(API%2012%2B)-2563eb?style=flat-square&labelColor=3f3f46" alt="支持 HarmonyOS NEXT API 12+"></a>
  <a href="./docs/development.md"><img src="https://img.shields.io/badge/%E6%8A%80%E6%9C%AF%E6%A0%88-ArkTS%20%7C%20ArkUI-0f766e?style=flat-square&labelColor=3f3f46" alt="ArkTS 与 ArkUI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-AGPL--3.0-71717a?style=flat-square&labelColor=3f3f46" alt="AGPL-3.0 开源许可证"></a>
</p>

<h3>颜值也是生产力。</h3>

<p>
  <b>Kettu</b> 纯血鸿蒙原生 ArkTS / ArkUI 移动客户端 —— 在鸿蒙手机与平板上随时连接你电脑里的<br>
  <b>Claude Code</b>、<b>Codex</b>、<b>OpenCode</b>、<b>Pi</b> 等 48 款编码 Agent，全程端到端加密。
</p>

<p>
  <a href="https://github.com/KettuAI/Kettu">桌面端</a> ·
  <a href="https://github.com/KettuAI/ios">iOS 版</a> ·
  <a href="https://github.com/KettuAI/android">Android 版</a> ·
  <a href="https://www.kettu.sh/zh-CN/">官网</a> ·
  <a href="https://www.kettu.sh/zh-CN/docs/">文档</a> ·
  <a href="https://github.com/KettuAI/relay">自建中继</a> ·
  <a href="https://kettu.sh/discord">Discord</a> ·
  <a href="https://t.me/KettuAI">Telegram 群</a> ·
  <a href="https://www.kettu.sh/zh-CN/community/">交流群</a> ·
  <a href="./README.md">English</a>
</p>

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/mobile-dark.webp">
    <img src="./assets/mobile-light.webp" width="100%" alt="Kettu 移动端体验：多电脑聚合会话收件箱、会话内代码 Diff 审批与移动端提问卡片">
  </picture>
</p>

<a id="当前进度"></a>

## 当前进度

Kettu for HarmonyOS（`sh.kettu.harmonyos`）是官方开源的纯血鸿蒙原生客户端，整体架构与体验严格对齐 [Kettu for iOS](https://github.com/KettuAI/ios)，基于 **HarmonyOS NEXT（API 12 / HarmonyOS 5.0+）** Stage 模型与 ArkTS / ArkUI 构建。

- **已完成（核心协议库 + MVP 核心页面）**：
  - `@kettu/kit` HAR 共享核心库：完整实现 **Noise_IK / IKpsk1** 端到端认证加密、填充加密通道分帧、v1/v2/v3 二维码与链接配对码编解码、单机/批量 6 位发现校验码、中继协议解析与 Ed25519 签名校验、离线推送密文信封拆包、代码语法高亮、线程流式补丁归约器与收件箱排序 —— 已通过 Kettu 全部 4 套共享协议测试向量校验。
  - 原生 ArkUI `entry` HAP 应用：1:1 移植 Kettu 深浅色视觉令牌、中英文即时切换、手机底部标签栏与平板/折叠屏分栏自适应、欢迎页与扫码/粘贴链接配对流程、多主机聚合「待你处理」收件箱、流式会话详情页（内联权限审批、结构化问答卡片、语法高亮代码 Diff）、桌面级底部输入托盘 Composer、主机管理页、设置页与内置离线演示模式。
- **后续分批补齐（详见 [docs/architecture.md](./docs/architecture.md)）**：
  - 第二批：完整 Bots 协调工作台、可视化 Workflows 流程图、项目文件浏览与 Git Diff 变更面板、交互式 VT100 终端与远程设备预览。
  - 第三批：ArkWeb 沙箱 Artifacts 查看器、定时例程 Routines、完整用量图表、华为 Push Kit 端到端推送、服务卡片（FormExtensionAbility）与系统分享扩展。

## 隐私与端到端加密

- **本地优先、零遥测**：你的会话、代码、文件与 Agent 凭据始终保存在你自己的电脑上。
- **全程端到端加密**：`@kettu/kit` 完整实现 `Noise_IK_25519_AESGCM_SHA256` 与 `Noise_IKpsk1_25519_AESGCM_SHA256`，无论是局域网 / VPN 直连还是通过中继转发，中继节点都只能看到无法解密的密文。
- **自主可控、免账号直连**：设备私钥保存在本机，每台电脑须经 6 位校验码确认后才会放行；支持局域网免账号直连、官方多区域中继，或无缝接入你自己的开源自建中继 [`KettuAI/relay`](https://github.com/KettuAI/relay)。

## 源码构建与开发

编译与运行 `.hap` 安装包需要 **DevEco Studio 5.0+**（**HarmonyOS SDK API 12+**）；运行 `@kettu/kit` 核心协议与测试向量验证仅需 **Node.js 22+**。

```sh
# 运行 @kettu/kit 协议、加密、中继、推送、配对与状态归约测试
npm test --prefix kettu_kit

# 编译鸿蒙 HAP（需本机安装 DevEco Studio 或 HarmonyOS Command Line Tools）
ohpm install --all
hvigorw assembleHap
```

详细环境配置、离线演示模式说明见 [docs/development.md](./docs/development.md)，iOS 到 HarmonyOS 的模块对照与移植路线图见 [docs/architecture.md](./docs/architecture.md)。

## 开源生态

| 仓库                                                                | 说明                                                                 |
| :------------------------------------------------------------------ | :------------------------------------------------------------------- |
| [**KettuAI/Kettu**](https://github.com/KettuAI/Kettu)               | 桌面工作台（macOS、Windows、Linux）、服务端无头 Daemon 与 Web 客户端 |
| [**KettuAI/ios**](https://github.com/KettuAI/ios)                   | 原生 SwiftUI iPhone & iPad 应用（iOS 18+）                           |
| [**KettuAI/android**](https://github.com/KettuAI/android)           | 原生 Kotlin & Jetpack Compose Android 应用（Android 8.0+）           |
| [**KettuAI/harmonyos**](https://github.com/KettuAI/harmonyos)       | 纯血鸿蒙原生 ArkTS & ArkUI 应用（HarmonyOS NEXT API 12+）—— _本仓库_ |
| [**KettuAI/relay**](https://github.com/KettuAI/relay)               | 轻量级 Go 自建中继服务（`kettu-relay`），用于端到端加密远程连接      |
| [**KettuAI/plugins**](https://github.com/KettuAI/plugins)           | 发布于 Kettu Marketplace（`@kettu-labs`）的官方沙箱插件源码          |
| [**KettuAI/workflows**](https://github.com/KettuAI/workflows)       | 发布于 Kettu Marketplace 的官方多 Agent 工作流模板                   |
| [**KettuAI/themes**](https://github.com/KettuAI/themes)             | 官方与社区配色主题库                                                 |

## 社区与参与贡献

- **欢迎共建**：诚邀鸿蒙开发者共同参与建设！欢迎用任意语言提交 [Issue](https://github.com/KettuAI/harmonyos/issues/new) 或 Pull Request。
- **用户交流群**：加入 [Discord（`kettu.sh/discord`）](https://kettu.sh/discord)、[Telegram 群（`@KettuAI`）](https://t.me/KettuAI)，或访问 [kettu.sh/zh-CN/community](https://www.kettu.sh/zh-CN/community/) 获取最新微信交流群二维码。
- **安全漏洞**：请按 [SECURITY.md](./SECURITY.md) 私密上报。

## 许可证

采用 [AGPL-3.0](./LICENSE) 开源许可（含 [LICENSE-EXCEPTION](./LICENSE-EXCEPTION) 中的华为应用市场 AppGallery 分发与 HarmonyOS 平台 SDK 附加许可）。
