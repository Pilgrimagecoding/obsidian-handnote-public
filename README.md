# HandNote — AI-Native Handwriting for Obsidian

**Write naturally. Think deeply. Create together.**

Open-source · Local-first · Agent-first · Model-agnostic

Write on iPad, Android tablets and desktop with Apple Pencil, a stylus, pen tablet, touch or mouse. Annotate documents and keep the original ink in `.handnote` files in your Obsidian vault. When you choose, invite an AI agent to read your notes, check a calculation or add an editable explanation.

**Handwriting works on its own. No AI, MCP, Node.js or Chromium required.**

**[Install from the Obsidian community directory](https://community.obsidian.md/plugins/handnote)** ·
[Releases](https://github.com/Pilgrimagecoding/obsidian-handnote-public/releases) ·
[FAQ](FAQ.md) ·
[中文说明](README.zh-CN.md) · [中文教程](docs/zh-CN/README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pilgrimagecoding/obsidian-handnote-public/HEAD/assets/branding/hero-dark.png">
  <img src="assets/branding/hero-light.png" alt="HandNote — Your handwriting, inside your vault. Handwritten notebook pages for Obsidian with Apple Pencil, touch and mouse. Beside the text, a real screenshot: a lecture page with handwritten notes and a vector sketch; four handwritten Chinese characters are selected with the lasso and converted to text.">
</picture>

## One-minute tour

https://github.com/user-attachments/assets/a0064f52-7d4f-4fa4-84c1-56af51b359ba

iPad clips: real Apple Pencil recordings of HandNote 0.8.1. Desktop clips: the released 0.8.1 files,
with the handwriting played back by a script (marked in the video). A longer tour with the 0.9
document import and a voice-over is [on YouTube](https://www.youtube.com/watch?v=XuCaMYtpDbQ).

## Write like on paper

Pressure-sensitive fountain pen, pencil, highlighter, dashed strokes and a laser pointer. The ink
is smoothed without lagging behind the pen, ends in a pointed stroke when you flick, widens when you
tilt the Apple Pencil and stays exactly where you wrote it when you lift the pen; zoom in up to
2400 %. Calibrate the pressure from your own writing in one tap. The shape pen turns casual strokes into lines, arrows, curves,
rectangles, ellipses (also tilted), triangles and regular polygons, and a nearly straight
highlighter stroke becomes a straight line. Pages come in A4, A5, A3 or Letter with blank, ruled,
grid or dotted paper.

Handwritten notebooks reopen at the last page, offset and zoom on each device. With the regular pen
or pencil, draw a line or outline and hold the tip still for about half a second to snap it into
shape. The shape toolbar also offers cuboids, cylinders, cones and square pyramids.
[What's new in 0.12.7](docs/release-notes/0.12.7.md).

![A handwritten lecture page in Obsidian: title, heading, two equations, Chinese and English lines and a vector sketch, with the pen toolbar open](assets/screenshots/desktop/01-handwriting.png)

## Pick up on another device

Turn on **Settings → HandNote → Reading → Sync reading progress across devices** on each device. Include the `HandNote Sync/` folder and its JSON files in your existing vault sync. If you sync manually, run sync on the device you just used, then on the one you want to read on.

For example, turn to page 4 on your computer and give it a couple of seconds to save the page number. Once the progress file arrives on your tablet, the same open notebook follows you to page 4. HandNote waits until you finish writing, erasing, editing or scrolling. If a selection is active, clear it to resume.

This option is off by default. It works with paged notebooks, including annotated PDFs. The most recent page turn wins, so keep device clocks in sync. Zoom, position within a page and whiteboard views stay local. Reading progress is stored separately from the notebook. [What gets shared](PRIVACY.md#optional-reading-progress).

## Annotate PDF, Word, PowerPoint and Excel

**Import document…** (command palette or the editor menu), or right-click a file in the file list
→ **Annotate in HandNote**. Every page of the document becomes a HandNote page of the same size, and
you write on it like on any other page.

- **PDF** — rendered by the PDF engine that comes with Obsidian. When you stop zooming, the current page gets priority. Recently viewed pages can show a cached preview while the sharper image renders.
- **Word** (.docx, and older .doc) — headings, styles, lists, tables, pictures and landscape
  sections, laid out into fixed pages.
- **PowerPoint** (.pptx) — one page per slide: backgrounds, shapes, text, pictures, groups, tables.
- **Excel** (.xlsx) — printed on A4 pages like OneNote, cells at their real size, number formats,
  fills, borders and merged cells. Formulas show the value saved in the file; HandNote does not
  recalculate.

New imports preserve the original document bytes and annotations inside one `.handnote` file,
without an additional imports-folder copy. Existing notes with external source documents remain
compatible. Macros never run and nothing is uploaded. Unsupported document content is listed on import.

![A PowerPoint slide about eigenvalues imported into HandNote, with a highlighted bullet, a circled formula box and handwritten margin notes "exam!", "key idea" and "see page 2"](assets/screenshots/desktop/07-import-annotate.png)

## Export selected pages

In a notebook, open **More → Export as PNG / SVG / PDF → Custom pages…**.
Enter `1-3, 5, 8-` for pages 1–3, page 5 and everything from page 8 onward.
Use `-3` for the first three pages. HandNote counts each page once and preserves notebook order.
A multi-page export produces a single PDF or a ZIP of PNG or SVG files with the original page numbers.

Choose **Copy as PNG** directly in the page picker or **Copy to clipboard** after preparing an export.
Even for PDF or SVG, the clipboard receives one PNG. Multiple pages stack vertically and may be
scaled down to fit. If your device denies clipboard access, you can still save the file.

## Zoom and annotate Markdown notes

Pinch to zoom from 50% to 800% in Reading view or Editing view, even with annotations off. On desktop, hold Ctrl or ⌘ and scroll. Tap the zoom percentage to reset to 100%. Toggling HandNote annotations in the same note keeps your zoom. Zooming alone leaves the Markdown file untouched and creates no annotation file.

Tap the HandNote pen icon at the top right of any Markdown note and write on it with the
same pens, highlighter, shape pen, eraser, lasso, text boxes, images and shapes as in a HandNote
note, right inside Obsidian's editor. The note stays editable: the Apple Pencil only writes, and a
finger tap on the text lets you type there. Pan into the margins and zoom from 50 % to 800 % with
the text laid out sharp at every size.

Annotations follow their line, and highlights follow the words they cover. Ink is saved beside the
Markdown note as `Note (HandNote).handnote`; **the `.md` file is never changed**. Existing `Note.md.handnote` files
remain at their original paths. In editing view, notes with annotations open annotation mode automatically.
Use the More menu to export Markdown and ink together as PDF, PNG or SVG, or to leave annotation
mode. The title-bar HandNote icon also toggles it. iPad zoom and inline SVG embed previews keep
text and ink sharp. Grouped ink shares one line anchor; nearby strokes written in quick succession
can group automatically (optional in settings). [What's new in 0.12.6](docs/release-notes/0.12.6.md).

## Read native ink with an AI agent

Ask a vision-capable agent to check a derivation. It can read the original LaTeX, examine a whole page, then redraw a small region from its strokes. Ask it to cite the page and flag unclear symbols. It can compare your notes with an imported PDF or follow an annotation to its Markdown paragraph. Reading supports concurrent requests and small batches.

The agent can also build a study page from editable formulas, text, shapes and mind maps. It can measure wrapped text, inspect layout bounds and preview the result.

<img src="assets/screenshots/desktop/08-mcp-layout.png" width="490" alt="Native study page with equations, a flowchart and a mind map rendered by HandNote MCP">

## Human–AI collaboration

Here an agent proposes a worked solution beside a handwritten answer in a PDF notebook. Review the proposed addition in the open desktop editor. You can keep reading, edit the new objects and undo the change.

![Reviewing a local formula addition in Obsidian](assets/screenshots/desktop/09-live-pdf.png)

## Link your notes

Write `[[Sketch.handnote]]` in a text box and tap the link to open another HandNote file, or link
to an ordinary Markdown note. Type `[[` to choose a file, or run **Insert link to a note**.
Links appear in Obsidian's graph/link index and follow target renames when automatic link updates
are enabled. The backlinks pane may not list links originating in `.handnote` files.

## Formulas as LaTeX

**Convert → Math** opens a LaTeX editor with a live preview: type the formula, then insert it next
to your handwriting or replace the ink. Formulas stay editable objects you can move, resize and copy
as Markdown (`$$…$$`). Handwritten-math recognition is available through MyScript with your own
keys; this plugin has no on-device math recognition.

![The formula editor: the handwritten equation on the left, the typed LaTeX and its rendered preview on the right, with buttons to insert beside or replace the handwriting](assets/screenshots/desktop/03-latex-formula.png)

## Pages, paper and objects

Many pages per note, reordered in the page sidebar; bookmark the pages you need often and list
only those. Text boxes, images, shapes with connectors and
editable formulas sit on the page with your ink; the lasso moves, resizes, rotates, recolours and
groups any of them. Long-press the page with a finger (right-click on desktop) to paste, add a text
box or insert an image right there.

![The page sidebar with three page thumbnails — ruled, grid and dotted paper — next to the open lecture page](assets/screenshots/desktop/04-pages.png)

## Infinite whiteboard

Next to notes with pages, HandNote makes **infinite whiteboards** (ribbon icon → *Infinite
whiteboard*): one canvas without edges, dotted by default, zoom out to 10 %. A note with pages can
be turned into a whiteboard in one step (undo brings it back): its pages become page frames, laid
out from left to right with their paper, imported documents and ink, and the lasso moves a whole
frame. Export the whole board or the current view as an image, or embed it in Markdown.

## Find your way

A hand tool (H) that only moves the page, a command for every tool and page action (give them
hotkeys in Settings → Hotkeys), go to page by tapping the page counter, a contents tab for PDFs with
bookmarks, and pull past the last page to add a new one.

## Plain files in your vault

Every note is a `.handnote` file in your vault, synced by whatever you already use. Embed a page in
any Markdown note with `![[Lecture 3.handnote]]`. No account, no server of its own. Saving is
careful: it checks the file was not changed by sync first, keeps a recovery journal and backups,
and opens damaged or newer-format files read-only.

![A Markdown note about linear algebra with the handwritten lecture page embedded below the text](assets/screenshots/desktop/05-in-your-vault.png)

## Get started

1. In Obsidian: **Settings → Community plugins → Browse**, search for **HandNote**, then
   **Install** and **Enable**. (Or open the [directory page](https://community.obsidian.md/plugins/handnote)
   and press **Add to Obsidian**.)
2. Create a note: the **New handwritten note** command, or right-click a folder → **New HandNote**.
3. Write. Pick the lasso, circle a few words, press **Convert → Text**. The first time, HandNote
   offers to download the text model (size shown first); Chinese also works with the built-in
   offline engine, without any download.

Manual install: copy `main.js`, `manifest.json` and `styles.css` from the
[latest release](https://github.com/Pilgrimagecoding/obsidian-handnote-public/releases/latest) into
`<vault>/.obsidian/plugins/handnote/` and enable HandNote. The SHA-256 of each file is in the
release notes, and releases carry GitHub build-provenance attestations.

## Optional AI integration

1. In **Settings → HandNote → AI integration**, choose a dedicated, fully synced folder and client. Start read-only. For the separate server use Node.js 22.13+ (22 LTS or 24+), npm 10+ and sandboxed Chrome or Chromium.
2. For first setup or changes, copy the client configuration. Run a terminal command yourself or merge the JSON entry into your client, then restart it and ask it to list notes. Your client can download `handnote-mcp@0.3.0` via npx. The plugin never installs or updates dependencies, launches an agent or opens a listening port. External AI services may receive requested images, text and metadata and may charge fees.
3. To create and append, explicitly grant `--write`. For controlled edits grant `--write --edit`. To work on a saved note open in a single desktop view, also **enable collaboration on this computer**. This switch is off by default. It cannot grant write access.

**Test connection** works on first setup and every later check. On desktop, this button starts a fresh read-only stdio probe with your local Node.js and the pinned MCP entry in your npm cache. It can query the npm cache location offline and, for Codex, check the registered HandNote command and permissions. It checks the handshake, tools and folder access without opening notes, granting permissions or installing software. Use trusted local tools and caches. If the package is missing, expand **First setup or change connection**, configure your client and let it load MCP before testing again. Other clients can optionally verify a reply from a live session.

<img src="assets/screenshots/desktop/10-ai-integration.png" width="520" alt="AI integration with read-only access and optional open-note collaboration enabled">

**Always ask** is the default. You can approve additions for one open note session after its first confirmation, or automatically allow supported additions from all local write-enabled clients for this vault. Open-view edits and deletions still require confirmation. Markdown additions require a unique existing anchor and confirmation. Existing freehand strokes are protected.

Save and finish syncing first. Local locks cannot see remote edits that have not synced. If the note changes, reread before retrying. Close all copies before writing with older versions. The server supports headless Linux and Docker. See the [MCP documentation](tools/headless/README.md) for limits and recovery.

## Platforms

| Platform | Status |
|---|---|
| iPad (Obsidian for iPadOS) with Apple Pencil | Primary target: pressure, tilt, palm rejection, finger pan / pinch, two-finger undo |
| Windows / macOS / Linux | Mouse, pen tablet, touch screen, keyboard shortcuts |
| iPhone / Android | Mobile editing uses the vault adapter without desktop coordination. Verify on your device. |

Requires Obsidian 1.11.4 or newer. On-device recognition on iPad / iPhone needs iPadOS / iOS 16.4
or newer.


Physical iPad, Android and macOS checks of this build are pending.

## Quick answers

- **Is HandNote an Obsidian plugin?** Yes: a community plugin listed in Obsidian's official
  directory (id `handnote`). It is made independently, not by the Obsidian team.
- **Does it work on the iPad with an Apple Pencil?** Yes, that is the main target: pressure, palm
  rejection, finger gestures for pan, zoom and undo.
- **Can it convert handwriting to text?** Yes, Chinese and English, on your device, after a one-time
  model download (15.8 MB / 7.5 MB). A built-in offline engine also reads neat Chinese.
- **Can I annotate documents?** Yes, since 0.9.0: PDF, Word (.docx, .doc), PowerPoint (.pptx) and
  Excel (.xlsx). The original file is not changed and nothing is uploaded.
- **Can I write on my Markdown notes?** Yes, since 0.12.1: by hand, in Obsidian's own editor. The
  `.md` file is not changed; the ink is saved beside it as `Note (HandNote).handnote`.
- **Is there an infinite canvas?** Yes, since 0.11.0: infinite whiteboards, and any note with
  pages can be turned into one.
- **Is there on-device handwritten-math recognition?** No. Type formulas as LaTeX with a live
  preview, or use MyScript with your own keys.
- **Is it free?** Yes, MIT-licensed, with no account, subscription or telemetry. Optional cloud
  services use your own keys.

<details>
<summary><strong>Gestures and shortcuts</strong></summary>

| Action | Pencil / pen | Finger | Mouse / keyboard |
|---|---|---|---|
| Write | draw | — (unless "finger drawing" is on) | drag |
| Pan / zoom | hand tool; desktop pen tablet: Space + drag, or a pen button set to middle click | one-finger drag / pinch | hand tool (H), space + drag, Ctrl + wheel |
| Undo / redo | — | two- / three-finger tap | Ctrl+Z / Ctrl+Shift+Z |
| Edit a text | tap it (lasso or text tool) | tap it | click it (lasso or text tool) |
| Pen ⇄ eraser | — | double-tap with one finger | 1 / E |
| Paste / add here | — | long-press the page | right-click, Ctrl+V |

</details>

## Lasso, then convert to text

Draw a loop around handwriting and choose **Convert → Text**. The ink is replaced in place by
editable text (Chinese and English), in one undo step, with candidates for uncertain characters and
a **Restore ink** button. Recognition runs **on your device**: the runtime is built into the
plugin, and the text models are downloaded once, when you ask ([details](#on-device-recognition-and-model-downloads)).

![Four handwritten Chinese characters selected with a lasso loop and converted to text; a bar below shows the candidate characters and Restore ink](assets/screenshots/desktop/02-convert-to-text.png)

## On-device recognition and model downloads

Settings → HandNote → Recognition and AI → **Local recognition**. The recognition runtime (ONNX Runtime Web 1.24.2, MIT)
is **built into the plugin**; it is never downloaded and starts only when you convert. The
recognition **models are not built in**: each one is downloaded separately, and only when you ask.

| Pack | Size | Downloaded from (first mirror that answers) | Used for | Licence |
|---|---|---|---|---|
| Chinese text — PaddleOCR PP-OCRv5 mobile rec (ONNX) + dictionary | 15.8 MB | PaddleOCR's official download (Baidu, paddle-model-ecology.bj.bcebos.com), Hugging Face `PaddlePaddle/PP-OCRv5_mobile_rec_onnx` (or hf-mirror.com); dictionary from the PaddleOCR GitHub repository (or its jsDelivr copy) | Chinese and mixed lines | Apache-2.0 (model card) |
| English text — PaddleOCR en_PP-OCRv5 mobile rec (ONNX) + dictionary | 7.5 MB | as above (`en_PP-OCRv5_mobile_rec_onnx`) | English lines | Apache-2.0 (model card) |
| Hand font — Excalifont + Xiaolai (optional) | up to 12.1 MB, loaded per character | Excalidraw's npm package / repository (npmmirror, jsDelivr, GitHub, Fastly) | hand-lettered look for converted text | SIL OFL 1.1 |

- **When:** only after you press a pack's **Download** button in Local recognition, or accept the
  offer shown when you convert without the model. The size is shown first. Nothing is downloaded at
  startup, on install, on update or in the background.
- **Checked:** every file has a fixed size and SHA-256 in the plugin; a file that does not match is
  discarded. There is no automatic model update: new models only come with a new plugin version, and
  you still press the button.
- **Stored:** in this device's app storage (IndexedDB, per device). Never in your vault, never
  synced. Uninstalling HandNote does not delete them; delete them in Local recognition first.
- **Uploaded:** nothing. The download requests are plain file requests (short HEAD requests first to
  find a mirror that answers). Your notes and your handwriting never leave the device for local
  recognition.
- **Offline:** after the download, recognition works without a connection. Without the models,
  writing and everything else still works; Convert → Text can use the built-in offline Chinese
  engine.
- Blocked mirrors: **Import files** accepts the same files from disk (same hash check). **Run
  self-test** shows what works on this device and which mirrors answer.

## Optional cloud services

Nothing is sent anywhere unless you set it up yourself:

- **MyScript** (Settings → HandNote → Recognition): your own MyScript keys. The strokes of a
  selection are sent to MyScript after a confirmation, for text or math. MyScript's terms and
  pricing apply.
- **AI providers** (Settings → HandNote → AI): OpenAI, Anthropic, Google Gemini, DeepSeek, Alibaba
  Cloud Qwen, or any OpenAI-compatible endpoint, with your own key — to turn a sketch into a mind
  map or a flowchart, or read text from a picture. A picture of the selection is sent after a
  confirmation. The provider's pricing applies.

Keys are kept in Obsidian's secret storage, never in settings files or notes.

## Privacy

Desktop views use guarded Node file APIs for temporary markers beside open notes and a local per-view watcher outside the vault under `%LOCALAPPDATA%/HandNote/mcp-live-v2` or `~/.local/state/HandNote/mcp-live-v2`. Markers protect open files. The watcher starts only after you opt in on this computer and never runs on mobile. Keep that directory and recovery copies private and outside sync. See the [setup and recovery guide](docs/ai-integration/MCP_GUIDE.md), [server documentation](tools/headless/README.md) and [dependency inventory](docs/ai-integration/DEPENDENCIES.md).

No telemetry, no analytics, no account, no server of its own. Every network request — service,
purpose, data sent, cost, offline behaviour — is listed in [PRIVACY.md](PRIVACY.md).

## Known limitations

- **No on-device math recognition.** Type formulas as LaTeX, or use MyScript with your own keys.
  Notes with formulas made by any HandNote version open and edit normally.
- Recognition is trained on general handwriting: unusual or very small writing, or several scripts
  in one line, are read less reliably. Uncertain results come with candidates, and the ink is kept
  until you choose.
- A note made with a newer HandNote opens read-only in an older one. Update HandNote on every
  device that edits the same notes.
- Imported Word / PowerPoint / Excel files are re-laid out by HandNote, not by Microsoft Office:
  page breaks and fonts can differ slightly, and charts, SmartArt, animations, headers / footers and
  footnotes are not shown. Older .ppt / .xls must be saved as .pptx / .xlsx or PDF first. Office
  files get a small `.handnote-layout.json` beside them — let your sync tool sync it.
- Notes with imported pages use file format 6: HandNote 0.8.x opens them read-only. Whiteboards
  and the curve shapes added in 0.11 use format 7: HandNote 0.10 and older open them read-only.
- Handwriting written with 0.11 or newer also stores the drawn ink, so those notes are about
  1.6–1.9 times larger than before.
- Ink on Markdown notes shows only in the editing view (not in reading view or embeds), supports combined PDF / PNG / SVG export, and its lasso has no Convert / AI. Ink follows its line, not the shape
  of the sentence; on a device with another font or width its horizontal position can differ.
- Phone toolbars scroll horizontally and popovers fit narrow screens; physical phone verification is still limited.
- `main.js` is about 6.5 MB because the recognition runtime is built in. Obsidian Sync's Standard
  plan does not sync files over 5 MB, so with that plan install HandNote on each device from
  Community plugins (your notes sync as usual).

More answers: [FAQ.md](FAQ.md).

## Feedback

Bugs and ideas: [GitHub issues](https://github.com/Pilgrimagecoding/obsidian-handnote-public/issues)
(please do not attach private notes or keys). Security problems: [SECURITY.md](SECURITY.md).

## Support HandNote

I develop and maintain HandNote independently. If you find it useful, a coffee helps me test more pens and tablets, fix bugs and keep improving the writing experience.

[![Buy me a coffee on Ko-fi](assets/branding/support-kofi.svg)](https://ko-fi.com/handnote)

[![Support HandNote on Afdian](assets/branding/support-afdian.svg)](https://ifdian.net/a/handnote)

Sponsorship is voluntary. You can use every HandNote feature without sponsoring. Bug reports, translations and code contributions are just as welcome. Ko-fi and Afdian handle payments on their own sites. HandNote never collects payment details.

## Licence

HandNote's own code: [MIT](LICENSE). Parts made by others keep their own licences and are **not**
covered by HandNote's licence: ONNX Runtime Web inside `main.js` (MIT, © Microsoft Corporation),
the Chinese stroke data inside `main.js` (Arphic Public License, `vendor/hanzi-mmah/`), and the
optional downloads (Apache-2.0, SIL OFL 1.1). Details and licence texts:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

HandNote is an independent community plugin. It is not made by, affiliated with or endorsed by
Obsidian, MyScript, Goodnotes, Xmind, Excalidraw or Microsoft. Screenshots: Obsidian desktop with
HandNote 0.8.1 in a demo vault (the import screenshot: HandNote 0.9.0); the handwriting in them is
played back by a script.
