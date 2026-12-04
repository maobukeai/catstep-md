<div align="center">

<img src="app/public/brand-mark.png" width="88" alt="Catstep MD Logo" />

# 猫步 MD (Catstep MD)

**Leise Schritte, flüssige Gedanken. Der leichtgewichtige Markdown-Editor im Typora-Stil, in dem Agenten leben.**

[![Version](https://img.shields.io/badge/version-v1.0.17-2ea043.svg)](https://github.com/maobukeai/catstep-md/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-blue.svg)](https://github.com/maobukeai/catstep-md/releases)
[![Bundle Size](https://img.shields.io/badge/installer-~16%20MB-0ea5e9.svg)](https://github.com/maobukeai/catstep-md/releases)
[![MCP Ready](https://img.shields.io/badge/MCP-Built--in%20Server-8A2BE2.svg)](https://github.com/maobukeai/catstep-md)

🌐 **[简体中文](README.md)** · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português](README.pt.md) · [Italiano](README.it.md) · [Polski](README.pl.md) · [Nederlands](README.nl.md) · [Türkçe](README.tr.md) · [Svenska](README.sv.md) · [Українська](README.uk.md)

[**Download Releases**](https://github.com/maobukeai/catstep-md/releases) · [**Gitee Mirror**](https://gitee.com/maobukeai/catstep-md) · [**Roadmap**](docs/roadmap.md) · [**Privacy & Security**](#privacy--security)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/catstep-hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/catstep-hero-light.png" />
    <img src="docs/screenshots/catstep-hero-light.png" width="100%" alt="Catstep MD v1.0.17 Aurora Glass UI (adapts to GitHub theme)" />
  </picture>
</p>

---

## 🍃 What is Catstep MD?

Your notes should simply be transparent Markdown files in a local folder.

**Catstep MD** is a fast, distraction-free, open-source Markdown editor engineered on **Tauri 2 + Rust + Vue 3 + CodeMirror 6**. Weighing only **~16 MB**, it launches in milliseconds, consumes less than a quarter of the memory of typical Electron apps, and unites **Typora-grade live preview**, **Aurora Glass translucent craft**, a **first-class AI Agent + native MCP endpoint**, and an **AutoGit local version time machine**.

---

## ✨ Key Highlights

### 1. 🎨 Aurora Glass Craft × Typora-Grade Writing
- **WYSIWYG Live Preview**: Seamless typing and rendering. Markdown tokens reveal on the active line and render cleanly as you move away;
- **Jelly Glider Motion & Frosted Overlays**: Fluid sliding segmented switches, frosted Aurora modals, and unified theme-adaptive dropdowns across every surface;
- **Rich Authoring Blocks**: In-place interactive tables (`Tab` navigation & Enter row expansion), KaTeX math, Mermaid diagrams, tldraw boards, and smooth-damped outline scrolling;
- **Theme-Adaptive Source Mode (`Ctrl+/`) & 15+ Themes**: Subdued syntax hierarchy matching your active accent across Light, Night, Nord, Dracula, Amber, and community themes.

### 2. 🤖 Built-in Catstep AI Assistant & Native MCP Endpoint
- **Sidebar AI Agent Panel**: Multi-turn context-aware chat over your active note or vault with `@` mentions and quick presets;
- **Selection Rewrite & Polish**: Polish, expand, fix grammar, de-AI-ify, or run custom prompts with one-click insert/replace;
- **14+ Direct LLM Providers (BYOK)**: OpenAI, Claude, Gemini, DeepSeek, Qwen, GLM, Kimi, Doubao, SiliconFlow, and local Ollama — credentials stored in your OS keychain;
- **Built-in `catstep-mcp` Server**: Let external agents (Claude Code, Cursor, Codex, Windsurf) read, search, and edit your local vault directly.

### 3. ⚡ Ultra-Lightweight Across Desktop, Mobile & Web
- **Native Desktop**: Windows (`x64 / ARM64 .msi` ~16 MB), macOS (`Apple Silicon .dmg`), Linux (`.AppImage / .deb / .rpm`);
- **Dedicated Android Mobile UI**: Floating Aurora bottom dock, top Markdown accessory bar, floating find bar, and swipe-down outline & export sheets;
- **Browser Web Clipper**: Companion Chrome (MV3) and Firefox extensions to save web articles cleanly into local Markdown.

### 4. 🛡️ 100% Local-First & AutoGit Time Machine
- **Zero Lock-in**: Plain `.md` files with `[[wikilink]]` bi-directional links, backlinks, and neighborhood graphs;
- **AutoGit Version History**: Automatic lightweight local commits on save with line-level diffs and one-click restore;
- **Local RAG Search**: Offline semantic search across your local workspace.

---

## 📸 Real Screenshots Gallery (v1.0.17)

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-ai-agent.png" alt="Built-in Catstep AI Agent" />
      <br />
      <strong>🤖 Built-in Catstep AI Assistant</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-command-source.png" alt="Aurora Frosted Command Palette" />
      <br />
      <strong>⌘ Aurora Command Palette (Ctrl+Shift+P)</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-settings-themes.png" alt="Settings & Theme Marketplace" />
      <br />
      <strong>⚙️ Aurora Glass Settings &amp; Theme Hub</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/catstep-mobile-aurora.png" alt="Android Mobile Dock & Gesture Sheets" />
      <br />
      <strong>📱 Mobile Aurora Dock &amp; Gesture Sheets</strong>
    </td>
  </tr>
</table>

---

## 📊 Feature Comparison

| Feature | Catstep MD | Obsidian | Typora |
| :--- | :---: | :---: | :---: |
| **License** | **MIT (Free & Open Source)** | Proprietary (Free personal) | Paid Commercial ($14.99) |
| **Architecture** | **Tauri 2 (Rust + Native WebView)** | Electron | Electron |
| **Windows Installer** | **~16 MB (Ultra Lightweight)** | ~120 MB | ~95 MB |
| **WYSIWYG Live Preview** | ✅ **Typora-grade live typography** | ✅ Live Preview | ✅ Classic WYSIWYG |
| **Aurora Glass & Motion** | ✅ **Unified translucent UI & gliders** | ❌ Standard flat UI | ✅ Minimal native UI |
| **Built-in AI (BYOK)** | ✅ **14+ providers + inline polish** | 🟡 Third-party plugins | ❌ None |
| **Bundled MCP Server** | ✅ **Out-of-the-box external agents** | ❌ No official support | ❌ None |
| **AutoGit Time Machine** | ✅ **Auto commits + visual diff** | 🟡 Community plugin | ❌ Basic history |
| **Mobile Gesture UI** | ✅ **Android APK + swipe drawers** | ✅ Mobile app | ❌ Desktop only |
| **Data Privacy** | ✅ **100% local + OS keychain** | 🟡 Paid sync cloud | ✅ Local files |

---

## 🚀 Download & Installation

Grab the latest builds from [**GitHub Releases**](https://github.com/maobukeai/catstep-md/releases):

- **Windows (x64 / ARM64)**: `.msi` installer (~16 MB);
- **macOS (Apple Silicon)**: `.dmg` image;
- **Linux (x86_64 / aarch64)**: `.AppImage`, `.deb`, and `.rpm` packages;
- **Android**: `CatstepMD_*_universal.apk` / `arm64-v8a.apk` (plus `.aab`);
- **Web Clipper & Standalone MCP**: Chrome/Firefox clipper zips & `catstep-mcp-*` binaries included in release assets.

---

## 🔒 Privacy & Security

1. **Strictly Local**: All Markdown files, histories, and local vector indexes live exclusively on your disk.
2. **OS Keychain Credentials**: API keys are encrypted in Windows Credential Manager, macOS Keychain, or Linux Secret Service.
3. **Direct Vendor Connections**: AI calls go directly from your device to your chosen provider.
4. **Open & Auditable**: MIT-licensed source code plus `SHA256SUMS.txt` verification on every release.

---

## 🛠️ Building from Source

Prerequisites: Rust (stable), Node.js 18+, pnpm 10+.

```bash
git clone https://github.com/maobukeai/catstep-md.git
cd catstep-md/app
pnpm install
pnpm dev            # or `pnpm tauri dev`
pnpm i18n:check && pnpm test && pnpm build
pnpm tauri build
```

---

## 🤝 Community & License

- **Issues & Feature Requests**: [GitHub Issues](https://github.com/maobukeai/catstep-md/issues)
- **Discussions**: [GitHub Discussions](https://github.com/maobukeai/catstep-md/discussions)
- **Roadmap**: [docs/roadmap.md](docs/roadmap.md)

Licensed under the [MIT License](LICENSE). Built with Tauri 2, Vue 3, CodeMirror 6, markdown-it, KaTeX, Mermaid, tldraw, and libgit2.
