# Privacy

HandNote is an Obsidian plugin that runs on your device. It has **no telemetry**, no analytics, no
accounts and no server of its own. Your notes are `.handnote` files in your vault; HandNote never
uploads them.

Importing documents (PDF, Word, PowerPoint, Excel) happens entirely on your device: the file is read
and laid out locally, no macros run, remote images and links in the file are not loaded, and nothing
is uploaded.

The plugin goes online only for the features below, and only after you turn the feature on or press
the button that starts it. Without a network connection, everything except these features keeps
working.

## Network requests

| Feature (off until you use it) | Service | Purpose | What is sent | Cost | Offline |
|---|---|---|---|---|---|
| **On-device recognition: model download** (Settings → HandNote → Local recognition → Download, or the offer after a conversion) | Mirrors carrying identical files: paddle-model-ecology.bj.bcebos.com (Baidu, the official PaddleOCR download), huggingface.co, hf-mirror.com, raw.githubusercontent.com, cdn.jsdelivr.net, fastly.jsdelivr.net, registry.npmmirror.com (unpkg.com only in builds without the built-in runtime) | Download the recognition models and the optional hand font. The size is shown before you start. ONNX Runtime Web is built into the plugin and is never downloaded. | Ordinary file requests: no note content, no identifiers. Short HEAD requests first, to find a mirror that answers. | Free | Recognition, once downloaded, works offline. The download itself needs a connection; files can also be imported from disk. |
| **On-device recognition: converting** | none | Text recognition runs on your device (WebAssembly in a background worker). This version has no on-device math recognition; typing a formula as LaTeX sends nothing either. | nothing | Free | Works offline |
| **MyScript** (only if you choose MyScript as the engine and enter **your own** MyScript keys) | cloud.myscript.com (MyScript SAS) | Handwriting → text / math | The pen strokes (coordinates and timing) of the selection you convert, after a confirmation that you can turn off. Keys are sent in request headers. | MyScript's own terms and pricing apply to your account | Not available offline; nothing is sent |
| **AI tools** (only if you add an AI provider with **your own** API key) | The provider you configure: OpenAI, Anthropic, Google Gemini, DeepSeek, Alibaba Cloud Qwen (DashScope), or an OpenAI-compatible endpoint you enter | Mind map / flowchart from a sketch, picture text, and the optional vision fallback for conversion | A picture of the selection you send, and a short instruction, after a confirmation | The provider's own pricing applies to your account | Not available offline; nothing is sent |
| **Hand font (0.4, optional)** | github.com (LXGW WenKai Lite release) | Optional handwriting-style font | File request only | Free | Previously downloaded font keeps working |

**Model files (on-device recognition):** downloaded only when you press Download (or accept the offer
after a conversion), after the size is shown; checked against a fixed SHA-256; stored in this
device's app storage (IndexedDB), not in the vault and not synced; never updated automatically;
deleted from Settings → Local recognition. Converting with them sends nothing anywhere and works
offline. Sizes and sources: README, "On-device recognition and model downloads".

HandNote does not choose a provider for you, has no keys of its own, and never sends anything
automatically. The default conversion engine is on-device. Selecting MyScript or an AI provider is
a separate opt-in, and a confirmation shows what will be sent.

## What stays on your device

- `.handnote` notes (your vault; synced only by the sync tool you use).
- Settings: `<vault>/.obsidian/plugins/handnote/data.json`. It holds **no keys**, only the names
  under which Obsidian's secret storage keeps them.
- Obsidian's vault-scoped local storage on each device holds the last page, offset and zoom for
  each handwritten notebook, keyed by its file path.
- Note links: text-box wikilinks are read from `.handnote` files and published to Obsidian's local
  graph/link index. A rebuildable cache of file paths, modification times, sizes and link targets
  is stored at `<vault>/.obsidian/plugins/handnote/links.json`; nothing is uploaded. Target renames
  update linked text only when Obsidian's automatic internal-link updates are enabled.
- API / MyScript keys: Obsidian's secret storage.
- Recovery journal and backups: `<vault>/.obsidian/plugins/handnote/journal/` and `backups/`, to
  recover unsaved strokes after a crash.
- Recognition models and fonts: this device's browser storage (IndexedDB `handnote-models`). They
  are never in your vault and never synced; you can delete them in Settings.
- Diagnostics (input, performance, local-recognition self-test): shown on screen. They leave the
  device only if you copy them yourself.

## Optional reading progress

**Sync reading progress across devices** is off by default and must be enabled separately on each device. When enabled, HandNote can share the saved page of the current notebook and updates the page as you navigate. Each device writes its own `HandNote Sync/reading-<random ID>.json` in the vault. It contains notebook and page IDs, page indexes and timestamps for up to 500 notebooks. Anyone with access to this folder could infer which pages you read and when. The files contain no note text, ink, file paths, zoom levels or page offsets.

Your existing sync tool transfers these files. HandNote uses the Obsidian vault API and does not connect to a sync server. Turning this setting off stops sharing on that device and leaves existing files in place.

## Files outside the vault

Desktop editing creates a temporary, empty hidden marker beside an open HandNote file. Its name includes a shortened host hash and a process ID. Sync tools may copy this marker. Only on a desktop Test connection click, HandNote can query the local npm cache location offline, verify the pinned server entry outside the vault and run it with Node.js over stdio. It sends the selected folder to this local process and checks the MCP handshake, tools and a filtered file listing that returns no note paths. In Codex mode it also queries the HandNote registration via the local CLI. It does not persist the output, run a shell, register services, install software or grant write access. The check ends after the replies, cancellation or timeout. The optional external MCP client uses npx to fetch the selected release and may send text, metadata and images to an AI provider. The separate stdio server reads the configured vault, including linked PDF and Markdown sources. When explicitly enabled, edits store full local backups outside the vault in HandNote/mcp-backups-v1. Only after you enable collaboration on this computer (off by default), the desktop editor watches a per-view directory under `HandNote/mcp-live-v2` in the account's local application data (or `~/.local/state`). A live request contains proposed objects, a revision, and temporary identifiers. A random local key is created per open view to sign both requests and replies. It is never put in the note. Approval defaults to asking every time. Changes to existing objects and Markdown additions always require confirmation in an open view. A local per-vault preference can instead allow additions after the first approval in each open note or automatically for all local write-enabled clients. Session approvals are memory-only. Use automatic mode only with a trusted OS account and local software. This mechanism does not authenticate programs against other processes running under the same account. The server and editor clean up the files on completion or close. An abrupt shutdown can leave local files. Keep this directory private and outside sync. See [recovery and retention](docs/ai-integration/MCP_GUIDE.md).

The editor also checks the local Node, npm, npx, and browser paths on request. The desktop integration never starts an agent, installs packages, or opens a listening port. The watcher only processes local file requests for an open view. It is inactive on mobile.

Notes, attachments and the plugin's caches are stored inside your vault or the app's browser
storage. Import reads the document you select. Export can write a generated PDF, PNG or SVG to
the local destination you choose through the save dialog or share sheet. Choosing Copy in the export
dialog writes a PNG of the selected pages to the system clipboard. This action does not read the
clipboard or save an export file. Your operating system may share the clipboard across devices.

Questions: open an issue (see `SECURITY.md` for anything security-related).
