<div align="center">

<img src="app/public/brand-mark.png" width="88" alt="猫步 MD (Catstep MD) Logo" />

# 猫步 MD (Catstep MD)

**步履轻盈，文思泉涌。本地优先、极光玻璃美学的轻量 Markdown 编辑器。**

[![Version](https://img.shields.io/badge/version-v1.0.18-2ea043.svg)](https://github.com/maobukeai/catstep-md/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-blue.svg)](https://github.com/maobukeai/catstep-md/releases)
[![Bundle Size](https://img.shields.io/badge/installer-~16%20MB-0ea5e9.svg)](https://github.com/maobukeai/catstep-md/releases)
[![MCP Ready](https://img.shields.io/badge/MCP-Built--in%20Server-8A2BE2.svg)](https://github.com/maobukeai/catstep-md)

🌐 **简体中文** · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português](README.pt.md) · [Italiano](README.it.md) · [Polski](README.pl.md) · [Nederlands](README.nl.md) · [Türkçe](README.tr.md) · [Svenska](README.sv.md) · [Українська](README.uk.md)

[**立即下载 (Releases)**](https://github.com/maobukeai/catstep-md/releases) · [**Gitee 镜像**](https://gitee.com/maobukeai/catstep-md) · [**功能路线图**](docs/roadmap.md) · [**隐私与安全**](#隐私与安全)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/catstep-hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/catstep-hero-light.png" />
    <img src="docs/screenshots/catstep-hero-light.png" width="100%" alt="猫步 MD v1.0.18 极光玻璃主界面（随 GitHub 深浅色模式自动切换）" />
  </picture>
</p>

---

## 🍃 什么是猫步 MD？

你的笔记应该只是一组纯粹透明的本地 Markdown 文件。

**猫步 MD (Catstep MD)** 是一款专为沉浸式写作与知识创作打造的开源 Markdown 编辑器。基于 **Tauri 2 + Rust + Vue 3 + CodeMirror 6** 架构，安装包仅 **~16 MB**，冷启动秒开、内存占用不到传统 Electron 编辑器的四分之一；将 **Typora 级实时排版体验**、**极光磨砂玻璃视觉语言**、**内置猫步 AI 与原生 MCP 服务端点**，以及 **AutoGit 本地版本时光机** 融为一体。

---

## ✨ 四大核心亮点

### 1. 🎨 极光玻璃美学 × Typora 级沉浸写作
- **所见即所得实时编辑（Live Preview）**：打字与排版合二为一，光标入行显现语法标记，离开即刻渲染成精致排版；
- **果冻滑块动效与极光浮层**：编辑 / 阅读 / 源码三态切换、设置面板与全域下拉框全面采用磨砂玻璃与果冻物理动效；
- **丰富富文本块支持**：就地交互式表格（`Tab` 流转、回车自动续行）、KaTeX 数学公式、Mermaid 架构图、交互白板与平滑大纲导航；
- **主题自适应源码模式（`Ctrl+/`）与多主题生态**：标题与语法颜色自动适配当前主题色，内置浅色、深色（Night）、Nord、Dracula 等 15+ 预设及社区主题工坊。

### 2. 🤖 内置猫步 AI 助手 × 原生 MCP 协议端点
- **侧栏智能伴侣（Agent Panel）**：支持关联当前笔记与全库上下文多轮对话、快速 `@` 引用与预设写作指令；
- **划词灵动润色**：选中文本即可一键猫步润色、扩写、语法纠错、去 AI 味或下达自定义指令，支持一键插入或替换原文；
- **14+ 大模型 BYOK 直连**：支持 OpenAI、Claude、Gemini、DeepSeek、通义千问、智谱 GLM、Kimi、豆包、硅基流动及本地 Ollama，API 密钥直存系统钥匙串；
- **内置 `catstep-mcp` Server**：外部 AI 工具（Claude Code、Cursor、Codex、Windsurf）可直接读写检索你的本地笔记仓库。

### 3. ⚡ 极致轻量 × 桌面与移动端全平台覆盖
- **桌面全端原生**：Windows（x64 / ARM64 `.msi` 仅 ~16 MB）、macOS（Apple Silicon `.dmg`）、Linux（`.AppImage` / `.deb` / `.rpm`）；
- **Android 移动端深度打磨**：悬浮极光底栏（灵感速记 / 猫步 AI / 设置）、顶部快捷排版条、页内查找条与手势滑动大纲/导出抽屉；
- **浏览器剪藏插件**：配套 Chrome (MV3) 与 Firefox 剪藏扩展，网页文章一键保存为本地 Markdown。

### 4. 🛡️ 100% 本地纯文本 × AutoGit 时光机
- **无任何云端锁定**：标准 `.md` 与本地文件夹存储，支持双向链接 `[[wikilink]]`、反向链接与关系图谱；
- **AutoGit 自动版本快照**：保存即在本地生成轻量 Git 提交，可随时查看行级 Diff 与一键时光回溯；
- **本地 RAG 向量检索**：支持离线语义检索你的整个笔记仓库。

---

## 📸 实机画面画廊（v1.0.18）

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-ai-agent.png" alt="内置猫步 AI 助手与实时编辑" />
      <br />
      <strong>🤖 内置猫步 AI 智能体 &amp; 上下文对话</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-command-source.png" alt="极光命令面板与全键盘指令中心" />
      <br />
      <strong>⌘ 极光磨砂命令面板（Ctrl+Shift+P）</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-settings-themes.png" alt="全新设置中心与主题工坊" />
      <br />
      <strong>⚙️ 极光玻璃设置中心 &amp; 主题工坊</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-mobile-aurora.png" alt="Android 移动端极光浮岛与手势抽屉" />
      <br />
      <strong>📱 移动端极光浮岛底栏 &amp; 手势操作抽屉</strong>
    </td>
  </tr>
</table>

---

## 📊 核心对比

| 能力维度 | 猫步 MD (Catstep MD) | Obsidian | Typora |
| :--- | :---: | :---: | :---: |
| **开源与授权** | **MIT（完全免费开源）** | 私有商业（个人免费） | 付费专有软件 ($14.99) |
| **技术架构** | **Tauri 2（Rust + 原生 WebView）** | Electron | Electron |
| **Windows 安装包大小** | **~16 MB（极致轻量）** | ~120 MB | ~95 MB |
| **所见即所得实时编辑** | ✅ **Typora 级流畅实时预览** | ✅ 实时预览 | ✅ 经典所见即所得 |
| **果冻动效 &amp; 极光视觉** | ✅ **全组件深度统一极光玻璃体验** | ❌ 标准扁平风格 | ✅ 原生简洁风 |
| **内置 AI 助手 (BYOK)** | ✅ **14+ 模型直连 + 划词去 AI 味** | 🟡 需第三方插件 | ❌ 无内置 AI |
| **原生 MCP 协议端点** | ✅ **内置开箱即用，联动外部 Agent** | ❌ 无官方支持 | ❌ 无 |
| **版本时光机 (AutoGit)** | ✅ **自动本地提交 + 行级 Diff 回溯** | 🟡 需配置 Git 插件 | ❌ 仅简易历史 |
| **移动端手势抽屉** | ✅ **独立 Android APK &amp; 触控排障适配** | ✅ 移动端 App | ❌ 无移动端 |
| **隐私安全** | ✅ **纯本地存储 + 密钥进系统钥匙串** | 🟡 官方云同步付费 | ✅ 纯本地 |

---

## 🚀 全平台下载安装

前往 [**GitHub Releases**](https://github.com/maobukeai/catstep-md/releases) 获取 `v1.0.18` 及最新构建产物：

- **Windows (x64 / ARM64)**：下载 `.msi` 安装包；
- **macOS (Apple Silicon)**：下载 `.dmg` 镜像拖入 `Applications`；
- **Linux (x86_64 / aarch64)**：提供 `.AppImage`、`.deb`、`.rpm`；
- **Android (安卓手机/平板)**：下载 `CatstepMD_*_universal.apk` 或 `arm64-v8a.apk`（同步提供 `.aab`）；
- **浏览器剪藏扩展**：Release 附件附带 `catstep-clipper-chrome.zip` 与 `catstep-clipper-firefox.zip`；
- **独立 MCP 服务二进制**：`catstep-mcp-*` 压缩包可供命令行或自动化环境单独部署。

---

## 🔒 隐私与安全

1. **纯本地优先**：所有笔记原文、配置与本地向量索引完全留在你的设备目录，零强制云端上传；
2. **系统级密钥隔离**：AI 接口密钥保存在 Windows Credential Manager / macOS Keychain / Linux Secret Service 中，绝不以明文落盘；
3. **端到端直连**：AI 请求由本机直连服务商官方 API，无第三方中转代理；
4. **代码全透明**：所有核心源码、构建脚本与校验哈希（`SHA256SUMS.txt`）均公开可审计。

---

## 🛠️ 从源码构建

环境要求：Rust (stable)、Node.js 18+、pnpm 10+。

```bash
# 克隆仓库
git clone https://github.com/maobukeai/catstep-md.git
cd catstep-md/app

# 安装前端依赖
pnpm install

# 启动前端热重载开发调试（或 pnpm tauri dev 启动桌面容器）
pnpm dev

# 运行类型、翻译、CJK 门禁与全部单元测试
pnpm i18n:check && pnpm test && pnpm build

# 构建桌面 Release 安装包
pnpm tauri build
```

---

## 🤝 参与贡献与社区

欢迎任何建议、Bug 反馈或 PR：
- **反馈与建议**：[GitHub Issues](https://github.com/maobukeai/catstep-md/issues)
- **社区讨论**：[GitHub Discussions](https://github.com/maobukeai/catstep-md/discussions)
- **功能路线图**：[docs/roadmap.md](docs/roadmap.md)

---

## 📄 开源协议与致谢

本项目基于 [MIT License](LICENSE) 开源发布。

致谢 Tauri 2、Vue 3、CodeMirror 6、markdown-it、KaTeX、Mermaid、tldraw、libgit2 与所有开源生态贡献者。
