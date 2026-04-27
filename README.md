# Relay - AI Conversation Snapshot Extension

Seamlessly continue AI conversations across platforms. Relay detects when your AI conversation is getting too long or hitting limits, scrapes the entire conversation, runs it through a local AI model inside the extension itself (no API key, no external calls), and generates a structured "Conversation Snapshot" that you can paste into any other AI to continue seamlessly.

## Features

- **Auto-detect context limits** on Claude, ChatGPT, and Gemini
- **Local AI inference** using Transformers.js and SmolLM2-360M-Instruct - runs entirely in your browser
- **Zero external API calls** for the core snapshot feature
- **Structured snapshots** with Mission, Decisions, Current State, Open Threads, Artifacts, Tone, and Continue From Here sections
- **One-click copy** with platform-specific prefixes for ChatGPT, Gemini, and Claude
- **Snapshot history** - save and revisit your last 20 snapshots
- **Smart truncation** for very long conversations (first 15% + last 35% + all code blocks)

## How to Install

1. Download or clone this repository
2. Open Chrome and navigate to `chrome://extensions/`
3. Enable **Developer mode** (toggle in the top-right corner)
4. Click **Load unpacked**
5. Select the `relay-extension` folder
6. The Relay icon will appear in your Chrome toolbar

## How to Use

### Manual Trigger
1. Navigate to any supported platform (claude.ai, chatgpt.com, or gemini.google.com)
2. Have a conversation going
3. Click the Relay extension icon in your toolbar - the side panel opens
4. Click **Generate Snapshot**
5. Wait for the AI model to process (first time downloads the model, about 300MB)
6. Copy the snapshot for your target platform and paste it into a new conversation

### Automatic Trigger
- When Relay detects a context limit warning on any supported platform, you will see:
  - A red badge on the extension icon
  - A toast notification on the page with a "Generate Now" button
- Click "Generate Now" to open the side panel and start generation automatically

## How to Test on Each Platform

### Claude (claude.ai)
1. Go to claude.ai and start a conversation
2. Have several exchanges (10+ messages recommended)
3. Click the Relay icon and generate a snapshot
4. The scraper looks for `data-testid` attributes with "human-turn" and "assistant-turn"

### ChatGPT (chatgpt.com)
1. Go to chatgpt.com and start a conversation
2. Have several exchanges
3. Click the Relay icon and generate a snapshot
4. The scraper uses `data-message-author-role` attributes

### Gemini (gemini.google.com)
1. Go to gemini.google.com and start a conversation
2. Have several exchanges
3. Click the Relay icon and generate a snapshot
4. The scraper looks for `user-query` and `model-response` elements

## First-Time Model Download

The first time you generate a snapshot, Relay downloads the SmolLM2-360M-Instruct model (approximately 300MB). This only happens once - the model is cached in the browser afterward. You will see a progress bar showing download progress.

**Note**: You need an internet connection for the first-time model download. After that, snapshot generation works offline.

## Free vs Pro

- **Free**: 3 snapshots per day, full history, all platforms
- **Pro**: Unlimited snapshots (Coming Soon - the upgrade button shows a "Coming Soon" modal)

Daily count resets at midnight.

## Folder Structure

```
relay-extension/
  manifest.json          - Chrome extension manifest (MV3)
  background.js          - Service worker for message routing and lifecycle
  sidepanel/
    sidepanel.html       - Side panel UI markup
    sidepanel.js         - Side panel controller logic
    sidepanel.css        - Dark-mode styles
  content/
    claude.js            - Claude.ai scraper and trigger detector
    chatgpt.js           - ChatGPT scraper and trigger detector
    gemini.js            - Gemini scraper and trigger detector
  worker/
    model.worker.js      - Web Worker for Transformers.js inference
  icons/
    icon16.png           - 16x16 extension icon
    icon48.png           - 48x48 extension icon
    icon128.png          - 128x128 extension icon
```

## Known Limitations

1. **DOM selectors may break**: AI platforms frequently update their DOM structure. The scrapers use multiple fallback strategies, but some selectors may need updating over time.

2. **Model quality**: SmolLM2-360M-Instruct is a small model (360M parameters). Snapshot quality may vary - it works best for structured summarization but may miss nuances in very complex technical conversations.

3. **Context window**: The model has an 8192 token context window. Very long conversations are automatically truncated using the first 15% + last 35% + all code blocks strategy.

4. **First load time**: The initial model download is approximately 300MB and may take a few minutes on slower connections.

5. **Browser memory**: Running an LLM in the browser requires some memory. If your system is low on RAM, you may experience slowness during inference.

6. **CSP compatibility**: The worker loads Transformers.js from CDN via a blob URL approach to work within Chrome extension CSP restrictions. If this fails in a future Chrome version, the library may need to be bundled locally.

## What to Build Next

- **Improved scrapers**: Add more robust fallback selectors for each platform as their DOMs evolve
- **Model upgrade**: Explore larger models (SmolLM2-1.7B) when WebGPU adoption improves
- **Export formats**: Support Markdown, JSON, and PDF export of snapshots
- **Cross-browser support**: Port to Firefox and Edge
- **Payment integration**: Wire up the Pro upgrade flow with Stripe or similar
- **Custom prompts**: Let users customize the system prompt for different use cases
- **Auto-save**: Automatically save snapshots when triggers are detected
- **Keyboard shortcuts**: Add configurable keyboard shortcuts for quick access
- **Multi-language**: Support snapshot generation in other languages

## Tech Stack

- Chrome Extension Manifest V3
- Transformers.js v3 (loaded from CDN in Web Worker)
- HuggingFaceTB/SmolLM2-360M-Instruct for local inference
- Chrome Side Panel API
- chrome.storage.local for persistence
- Vanilla JS - no frameworks, no build tools
