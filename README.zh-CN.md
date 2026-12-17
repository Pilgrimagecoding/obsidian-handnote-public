# HandNote — AI-Native Handwriting for Obsidian

**面向 AI 时代的原生手写知识系统**

自然书写，深入思考，共同创造。

Open-source · Local-first · Agent-first · Model-agnostic

在 iPad、Android 平板或电脑上自然书写，用 Apple Pencil、触控笔、数位板、手指或鼠标批注文档。原始笔迹保存在 Obsidian 仓库的 `.handnote` 文件中。需要时，再让你选择的 AI 阅读手记、检查推导或补充可编辑的批注。

**日常手写独立可用，无需 AI、MCP、Node.js 或 Chromium。**

**[从 Obsidian 社区插件目录安装](https://community.obsidian.md/plugins/handnote)** ·
[版本发布](https://github.com/Pilgrimagecoding/obsidian-handnote-public/releases) ·
**[中文教程](docs/zh-CN/README.md)** ·
[English](README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pilgrimagecoding/obsidian-handnote-public/HEAD/assets/branding/hero-zh-dark.png">
  <img src="assets/branding/hero-zh-light.png" alt="HandNote：手写笔记，就在你的仓库里。Obsidian 的手写笔记本页面，Apple Pencil、手指和鼠标都能写。右侧是一张真实截图：一页课堂手写笔记和向量草图，其中四个手写汉字被套索圈选并转换成了文字。">
</picture>

## 一分钟了解

https://github.com/user-attachments/assets/b9c49b44-824b-40c1-82b0-6e2e1367528b

iPad 片段：用 Apple Pencil 实拍的 HandNote 0.8.1。桌面片段：已发布的 0.8.1 文件，笔迹由脚本回放（视频中有标注）。包含 0.9 文档导入和英文配音的完整版在 [YouTube](https://www.youtube.com/watch?v=XuCaMYtpDbQ)。

## 中文教程

[安装与配置](docs/zh-CN/install.md) · [iPad 与 Apple Pencil](docs/zh-CN/ipad-apple-pencil.md) · [手写转文字](docs/zh-CN/handwriting-to-text.md) · [文档导入与批注](docs/zh-CN/documents.md) · [Markdown 笔记手写批注](docs/zh-CN/markdown-ink.md) · [公式](docs/zh-CN/formulas.md) · [常见问题](docs/zh-CN/faq.md) · [已知限制](docs/zh-CN/limitations.md)

## 像在纸上一样书写

压感钢笔、铅笔、荧光笔、虚线 / 点线和激光笔。笔迹平滑但不落后笔尖，快速提笔有笔锋，Apple Pencil 斜着写会变宽，松手时字不会挪动；最大可放大到 2400%。写几行字就能按自己的书写力度校准压感。形状笔把随手画的线条变成直线、箭头、曲线、矩形、椭圆（包括倾斜的）、三角形和正多边形；荧光笔画得差不多直时会变成直线。纸张有 A4、A5、A3、Letter，背景可选空白、横线、方格或点阵。

重新打开手写笔记时，电脑和 iPad 各自恢复上次的页面、页内位置和缩放。用普通笔或铅笔画出线条或轮廓，在终点停住约半秒即可规整成图形。图形工具栏还可以直接绘制长方体、圆柱、圆锥和四棱锥。[0.12.7 更新说明](docs/release-notes/0.12.7.md)。

![Obsidian 中的一页课堂手写笔记：标题、小标题、两个公式、中英文各两行和一个向量草图，上方是打开的笔工具栏](assets/screenshots/desktop/01-handwriting.png)

## 跨设备接着读

在每台设备上开启 **设置 → HandNote → 阅读 → 跨设备同步阅读进度**，并让现有同步工具同步库内的 `HandNote Sync/` 文件夹及其中的 JSON 文件。如果使用手动同步，请先在刚刚阅读的设备上同步，再在接着读的设备上同步。

例如，电脑翻到第 4 页，停留约两秒。进度文件同步到平板后，已打开的同一本手记会自动翻到第 4 页。正在书写、擦除、编辑或滚动时，HandNote 会等你操作结束。如果选中了对象或笔迹，请先取消选中。

此功能默认关闭，适用于分页手记和带批注的 PDF 手记。进度按时间比较，请保持设备时钟准确。页内位置、缩放和无限白板视图各自保留在本机。进度单独保存，翻页不会修改手记原稿。[查看共享的数据](PRIVACY.md#optional-reading-progress)。

## 批注 PDF、Word、PowerPoint 和 Excel

「导入文档…」（命令面板或编辑器菜单），或在文件列表里对文件右键 →「在 HandNote 中批注」。文档的每一页都会变成同样大小的 HandNote 页面，可以像普通页面一样书写。

- **PDF** 使用 Obsidian 自带的 PDF 引擎渲染。停止缩放后优先绘制当前页，回看最近读过的页面时可以先显示缓存预览，再恢复高清。
- **Word**（.docx 和旧版 .doc）：标题、样式、列表、表格、图片、横向分节，排成固定页面。
- **PowerPoint**（.pptx）：每张幻灯片一页，包括背景、形状、文字、图片、组合、表格。
- **Excel**（.xlsx）：像 OneNote 一样印在 A4 纸上，单元格保持原大小，显示数字格式、填充、边框、合并单元格。公式显示文件里保存的结果，HandNote 不会重新计算。

新导入的原始文档与笔迹一起封装在一个 `.handnote` 文件中，不再额外保存 `HandNote imports` 副本；旧笔记引用的外部文档仍兼容。不运行宏，不上传任何文件。导入时会列出文件中无法显示的内容（图表、动画、脚注等）。

![一张关于特征值的 PowerPoint 幻灯片导入到 HandNote 后的样子：一条要点被荧光笔标出，公式框被圈住，旁边有手写批注 "exam!"、"key idea" 和 "see page 2"](assets/screenshots/desktop/07-import-annotate.png)

## 导出指定页面

在分页手记中打开 **更多 → 导出为 PNG / SVG / PDF → 自定义页码…**。
输入 `1-3，5，8-` 选中第 1 至 3 页、第 5 页和第 8 页至末页。输入 `-3` 选中前 3 页。
支持中英文逗号和全角数字，实时显示选中页数。重复页自动合并，并按笔记原顺序导出。
多页 PDF 合并为一个文件，多页 PNG 或 SVG 打包为 ZIP，文件名保留原页码。

可以在选择页码时直接点**复制为 PNG**，或在导出准备好后点**复制到剪贴板**。
即使选择了 PDF 或 SVG，复制得到的也是一张 PNG。多页会纵向拼接，过长时自动缩小。
如果设备拒绝剪贴板权限，仍可保存文件。

## 缩放和批注 Markdown 笔记

普通 Markdown 在阅读和编辑视图中都能双指缩放，范围为 50% 到 800%。电脑上按住 Ctrl 或 ⌘ 滚动即可缩放。轻点右下角的倍率可恢复到 100%。在同一篇笔记中开启或退出 HandNote 批注会保留倍率。单独缩放不会改动正文，也不会创建批注文件。

在任意 Markdown 笔记右上角点 HandNote 笔尖图标，就能直接在 Obsidian 的编辑器里，用和 HandNote 笔记一样的钢笔、荧光笔、形状笔、橡皮、套索、文本框、图片和形状写批注。笔记仍然可以编辑：Apple Pencil 只写字，手指点一下正文就能在那里打字。可以左右拖到页边，缩放 50%–800%，每个大小下正文都重新排版、保持清晰。

批注跟着文字走：上面加行、删行时，笔迹、文本框、图片跟着所在的行移动；荧光笔跟着它划过的字。新批注保存在正文旁边的 `笔记名 (HandNote).handnote`，**`.md` 文件不会被改动**，已有批注仍兼容。可以把正文和批注一起导出为 PDF、PNG 或 SVG。成组笔迹共用一个文字锚点，连续写下且位置相近的笔迹可自动成组（设置中可关闭），套索移动后撤销／重做仍恢复对应位置。[0.12.6 更新说明](docs/release-notes/0.12.6.md)。

## 让 AI 阅读原生手记

例如，请支持视觉输入的 AI 检查一页推导。它可以先看整页，直接读取已有文字和 LaTeX，再从原始笔迹高清重绘看不清的区域。可以让它标注页码、保留不确定的符号，结合 PDF 原文或 Markdown 对应段落解释批注。支持并发请求和小批量阅读。

AI 还可以用可编辑的公式、文本框、图形和思维导图整理知识。它可以测量换行后的文本，检查对象边界，结合预览调整排版。

<img src="assets/screenshots/desktop/08-mcp-layout.png" width="490" alt="HandNote MCP 渲染的原生学习笔记，含公式、流程图和思维导图">

## 人机共同编辑

下图是桌面端的真实演示。AI 在 PDF 题目和手写答案旁提议补充解题公式。你可以在打开的手记里核对并允许这次操作，继续书写、编辑新增对象，也可以撤销。

![在 Obsidian 中确认公式批注](assets/screenshots/desktop/09-live-pdf.png)

## 笔记之间的链接与手机界面

在文本框输入 `[[草图.handnote]]` 可链接另一篇 HandNote，也可以链接普通 Markdown 笔记。输入 `[[` 会打开文件选择器，或使用「插入笔记链接」命令。链接以独立颜色和下划线显示，轻点即可打开，接入关系图／链接索引；目标文件改名时遵循 Obsidian 的自动更新链接设置。反向链接面板可能不显示来自 `.handnote` 的链接。

手机上的工具栏和子工具栏支持横向滑动，弹层适配窄屏和安全区，按钮保留可点按尺寸。手机布局画布倍率最高为 2 倍以降低内存占用，平板保留原有倍率；真机手机验证仍有限。

## 公式用 LaTeX

「转换 → 公式」会打开带实时预览的 LaTeX 编辑器：输入公式后，可以插入到手写旁边，或替换掉笔迹。公式是可编辑对象，可以移动、缩放，也可以复制为 Markdown（`$$…$$`）。手写公式识别可以通过 MyScript（你自己的密钥）完成；本插件不提供本机公式识别。

![公式编辑器：左边是手写的方程，右边是输入的 LaTeX 和渲染预览，下方有「插入到旁边」和「替换手写」按钮](assets/screenshots/desktop/03-latex-formula.png)

## 多页、纸张与对象

一篇笔记可以有很多页，在页面侧栏里拖动排序；常用的页面可以收藏，并只列出收藏的页面。文本框、图片、带连线的图形和可编辑公式与笔迹放在同一页上；套索可以移动、缩放、旋转、改色和编组它们。用手指长按页面（桌面版右键），可以在该位置粘贴、添加文本框或插入图片。

![页面侧栏里有三页缩略图（横线、方格、点阵纸），旁边是打开的课堂笔记页](assets/screenshots/desktop/04-pages.png)

## 无限白板

除了分页笔记，HandNote 还能新建**无限白板**（左侧 HandNote 图标 →「无限白板」）：一整块没有边界的画布，默认点阵，可缩小到 10%。分页笔记可以一步转成白板（撤销即可回去）：各页从左到右排成页面框，保留纸张、导入的文档和字迹，套索可以整体移动页面框。可以把整块白板或当前视图导出为图片，也可以嵌入 Markdown。

## 快速定位

抓手工具（电脑上按 H）只移动页面；每个工具和页面操作都是命令，可以在「设置 → 快捷键」里设置按键；点页码跳转到指定页；带书签的 PDF 有「目录」标签；在最后一页继续往下拉即可添加新页。

## 就是仓库里的普通文件

每篇笔记都是仓库里的一个 `.handnote` 文件，用你已有的同步方式同步。在任意 Markdown 笔记里用 `![[Lecture 3.handnote]]` 嵌入。不需要账号，插件也没有自己的服务器。保存很谨慎：先检查文件是否被同步工具改过，有恢复日志和备份，损坏的或由新版本创建的文件只读打开。

![一篇线性代数的 Markdown 笔记，正文下方嵌入了手写的课堂笔记页](assets/screenshots/desktop/05-in-your-vault.png)

## 快速开始

1. 在 Obsidian 中：**设置 → 第三方插件 → 浏览**，搜索 **HandNote**，点 **安装**，再点 **启用**。（也可以打开[目录页面](https://community.obsidian.md/plugins/handnote)，点 **Add to Obsidian**。）
2. 新建笔记：运行命令 **New handwritten note**，或在文件夹上右键 → **新建 HandNote**。
3. 开始书写。选择套索，圈住几个字，点「转换 → 文字」。第一次转换时，HandNote 会提示下载文字模型（先显示大小）；中文也可以直接使用内置的离线引擎，无需下载。

手动安装：从[最新版本](https://github.com/Pilgrimagecoding/obsidian-handnote-public/releases/latest)下载 `main.js`、`manifest.json`、`styles.css`，放进 `<仓库>/.obsidian/plugins/handnote/`，然后启用 HandNote。每个文件的 SHA-256 写在版本说明里，版本还附有 GitHub 构建来源证明（attestation）。

## 可选的 AI 集成

1. 在「设置 → HandNote → AI 集成」选择已同步的独立目录和客户端，从只读开始。单独运行 MCP 需要 Node.js 22.13+（22 LTS 或 24+）、npm 10+ 及启用沙箱的 Chrome 或 Chromium。
2. 首次配置或需要更改时，复制客户端配置。自行执行终端命令，或把 JSON 中的 HandNote 条目合并到客户端配置。重启客户端后让它列出手记。客户端通过 npx 按需下载 `handnote-mcp@0.3.0`。插件不会代装或更新依赖、启动 Agent 或开放监听端口。外部 AI 服务商可能接收请求的图像、文字和元数据，也可能收费。
3. 创建和追加需明确授予 `--write`，受控编辑需 `--write --edit`。如要对当前电脑上单个视图中已保存的手记协作，还要主动开启「在本机启用已打开手记的协作」。此开关默认关闭，不能授予客户端写权限。

**首次连接和日常复测都点「测试连接」**。桌面端每次点击都会用本机 Node.js 启动 npm 缓存中已校验入口的只读 MCP，检查握手、工具和目录访问。必要时离线查询缓存位置。选择 Codex 时还会核对 HandNote 注册项和实际权限。检测不会安装软件、修改权限或打开笔记正文。请使用可信的本机程序和缓存。尚未下载组件时，展开「首次配置或更改连接」，配置并重启客户端，让它加载 MCP 后再点同一按钮。其他客户端还可以选择核对实际会话回复。

<img src="assets/screenshots/desktop/10-ai-integration.png" width="520" alt="桌面设置中开启协作，客户端仍为只读">

追加默认每次询问。也可以在一篇手记首次确认后允许本次会话继续追加，或自动允许此电脑上对此库有写权限的所有本地客户端追加。打开时修改或删除已有对象仍需确认，Markdown 追加须有唯一锚点并单独确认。原始自由笔迹受保护。

写入前先保存并完成同步。本机锁看不到其他设备尚未同步的修改。遇到修订变化先重读。搭配旧版本写入前关闭所有副本。支持无界面 Linux 与 Docker。详见[配置与恢复说明](docs/ai-integration/MCP_GUIDE.md)和[部署文档](tools/headless/README.md)。

桌面视图在文件旁创建临时占用标记。只有开启协作时才监听库外本机请求目录。签名密钥、请求和有界恢复备份应保存在不参与同步的私有位置。移动端不会启动此监听。详见[隐私说明](PRIVACY.md)。

## 平台支持

| 平台 | 状态 |
|---|---|
| iPad（Obsidian iPadOS 版）+ Apple Pencil | 主要目标平台：压感、倾斜、防误触、手指平移和缩放、双指撤销 |
| Windows / macOS / Linux | 鼠标、数位板、触屏、快捷键 |
| iPhone / Android | 没有使用桌面专用接口，理论上可用，但未测试 |

需要 Obsidian 1.11.4 或更高版本。iPad / iPhone 上的本机识别需要 iPadOS / iOS 16.4 或更高版本。


此版本尚待 iPad、Android 和 macOS 真机复验。

## 快速回答

- **HandNote 是 Obsidian 插件吗？** 是。它收录在 Obsidian 官方社区插件目录（插件 ID `handnote`），由社区开发者独立开发，不是 Obsidian 官方出品。
- **支持 iPad 和 Apple Pencil 吗？** 支持，这是主要目标平台：压感、防误触，手指平移、缩放和撤销。
- **能把手写转成文字吗？** 能，中文和英文，在本机识别；第一次需要下载模型（中文 15.8 MB、英文 7.5 MB）。内置的离线中文识别不需要下载，适合工整中文。
- **能批注文档吗？** 能，从 0.9.0 起支持 PDF、Word（.docx、.doc）、PowerPoint（.pptx）和 Excel（.xlsx）。原文件不会被修改，也不会上传。
- **能在 Markdown 笔记上手写吗？** 能，从 0.12.1 起，直接在 Obsidian 的编辑器里写。`.md` 文件不会被改动，笔迹保存在 `HandNote annotations/` 里。
- **有无限画布吗？** 有，从 0.11.0 起支持无限白板，分页笔记也可以转成白板。
- **有本机手写公式识别吗？** 没有。可以用带实时预览的 LaTeX 输入公式，或用你自己的 MyScript 密钥。
- **免费吗？** 免费，MIT 开源，没有账号、订阅和遥测。可选的云服务使用你自己的密钥。

<details>
<summary><strong>手势与快捷键</strong></summary>

| 操作 | Pencil / 笔 | 手指 | 鼠标 / 键盘 |
|---|---|---|---|
| 书写 | 直接写 | —（除非打开「手指书写」） | 拖动 |
| 平移 / 缩放 | 抓手工具；电脑数位板：空格 + 拖动，或把笔的侧键设为中键 | 单指拖动 / 双指捏合 | 抓手工具（H）、空格 + 拖动，Ctrl + 滚轮 |
| 撤销 / 重做 | — | 双指 / 三指轻点 | Ctrl+Z / Ctrl+Shift+Z |
| 编辑文字 | 轻点它（套索或文字工具） | 轻点它 | 单击它（套索或文字工具） |
| 笔 ⇄ 橡皮 | — | 单指双击 | 1 / E |
| 粘贴 / 在此添加 | — | 长按页面 | 右键、Ctrl+V |

</details>

## 套索圈选，转换为文字

用套索圈住手写内容，点「转换 → 文字」。笔迹在原位被替换成可编辑的文字（中文和英文），一步即可撤销；不确定的字会给出候选，也可以「还原笔迹」。识别**在本机运行**：运行库内置在插件中，文字模型只在你要求时下载一次（[详情](#本机识别与模型下载)）。

![四个手写汉字被套索圈住并转换成文字，下方的条上显示候选字和「还原笔迹」](assets/screenshots/desktop/02-convert-to-text.png)

## 本机识别与模型下载

位置：设置 → HandNote → 识别与 AI → 本地识别。识别运行库（ONNX Runtime Web 1.24.2，MIT）**已内置在插件中**，不会下载，只在转换时启动。**识别模型不内置**：每个模型单独下载，并且只在你要求时下载。

| 识别包 | 下载大小 | 下载来源（先用能连上的镜像） | 用途 | 文件的许可 |
|---|---|---|---|---|
| 中文文字：PaddleOCR PP-OCRv5 mobile rec（ONNX）+ 字典 | 15.8 MB | PaddleOCR 官方下载（百度 paddle-model-ecology.bj.bcebos.com）、Hugging Face `PaddlePaddle/PP-OCRv5_mobile_rec_onnx`（或 hf-mirror.com）；字典来自 PaddleOCR 的 GitHub 仓库（或其 jsDelivr 副本） | 中文和中英混合 | Apache-2.0（模型卡） |
| 英文文字：PaddleOCR en_PP-OCRv5 mobile rec（ONNX）+ 字典 | 7.5 MB | 同上（`en_PP-OCRv5_mobile_rec_onnx`） | 英文行 | Apache-2.0（模型卡） |
| 手写字体：Excalifont + 小赖（可选） | 最多 12.1 MB，按字符加载 | Excalidraw 的 npm 包 / 仓库（npmmirror、jsDelivr、GitHub、Fastly） | 转换后文字的手写风格 | SIL OFL 1.1 |

- **何时下载**：只有在「本地识别」里点某个包的「下载」，或者转换时在提示里确认下载，才会下载；下载前先显示大小。启动、安装、更新时都不会在后台下载。
- **校验**：每个文件的大小和 SHA-256 都固定写在插件里，不一致就丢弃。模型不会自动更新：新模型只随新版插件提供，而且仍需你点击下载。
- **存放位置**：本设备的应用存储（IndexedDB，按设备）。不放进仓库，不会被同步。卸载插件不会删除模型，如需释放空间，请先在「本地识别」里删除。
- **是否上传**：不上传任何内容。下载只是普通的文件请求（先发几个很短的 HEAD 请求找能连上的镜像）。本地识别时，笔记和笔迹不会离开设备。
- **离线使用**：下载完成后无需联网即可识别。没有模型时，书写和其他功能照常可用；「转换 → 文字」可以使用内置的离线中文引擎。
- 网络连不上下载源时，可以用「导入文件」从本地导入同样的文件（同样按哈希校验）。「运行自检」会显示本设备哪些功能可用、哪些镜像能连上。

## 可选的云服务

只有在你自己配置后才会联网：

- **MyScript**（设置 → HandNote → 识别）：使用你自己的密钥。确认后，发送所选区域的笔迹坐标，用于文字或公式识别。费用按 MyScript 的条款。
- **AI 服务商**（设置 → HandNote → AI）：OpenAI、Anthropic、Google Gemini、DeepSeek、阿里云百炼 Qwen，或任意 OpenAI 兼容接口，使用你自己的密钥——把草图转成思维导图或流程图，或识别图片中的文字。确认后，发送所选区域的图片。费用按服务商的价格。

密钥只保存在 Obsidian 的密钥存储中，不写进设置文件或笔记。

## 隐私

没有遥测、没有统计、没有账号，也没有自己的服务器。所有联网行为（服务商、用途、发送的数据、费用、离线时的表现）都列在 [PRIVACY.md](PRIVACY.md)。

## 已知限制

- **没有本机公式识别。** 请用 LaTeX 输入公式，或使用 MyScript（你自己的密钥）。任何版本的 HandNote 创建的含公式笔记都可以正常打开和编辑。
- 识别模型针对一般手写训练：字写得特别小、笔迹比较特殊，或者一行里混写多种文字时，识别会差一些。不确定的结果会给出候选，在你选定之前保留原笔迹。
- 用新版本 HandNote 创建的笔记，在旧版本里只能只读打开。请在所有编辑同一批笔记的设备上更新插件。
- 导入的 Word / PowerPoint / Excel 由 HandNote 自己重新排版，而不是 Microsoft Office：分页和字体可能略有不同，图表、SmartArt、动画、页眉页脚、脚注不显示。旧版 .ppt / .xls 需要先另存为 .pptx / .xlsx 或 PDF。Office 文件旁边会有一个小的 `.handnote-layout.json`，请让同步工具同步它。
- 含导入页面的笔记使用文件格式 6，HandNote 0.8.x 只能只读打开。白板和 0.11 新增的曲线形状使用文件格式 7，HandNote 0.10 及更早版本只能只读打开。
- 用 0.11 及以后版本写的字会额外保存画出来的墨迹，这些笔记的文件约比以前大 1.6–1.9 倍。
- Markdown 笔记上的批注只在编辑视图显示（阅读视图和嵌入里看不到），支持正文与批注合成导出 PDF / PNG / SVG，套索没有「转换」和「AI」。笔迹跟着行走，不随句子变形；字体或宽度不同的设备上，横向位置可能有偏差。
- 手机工具栏支持横向滑动，弹层适配窄屏；真机手机验证仍有限。
- 因为识别运行库内置在插件中，`main.js` 约 6.5 MB。Obsidian Sync 标准版不同步超过 5 MB 的文件，使用标准版时请在每台设备上从「第三方插件」安装 HandNote（笔记本身照常同步）。

更多问答：[FAQ.md](FAQ.md)。

## 反馈

问题和建议：[GitHub Issues](https://github.com/Pilgrimagecoding/obsidian-handnote-public/issues)（请不要附上私人笔记或密钥）。安全问题：见 [SECURITY.md](SECURITY.md)。

## 支持 HandNote

我独立开发和维护 HandNote。如果它让你的学习或工作更顺手，欢迎请我喝杯咖啡。你的支持能让我测试更多手写笔和平板，修复问题，继续改进书写体验。

[![通过爱发电支持 HandNote](assets/branding/support-afdian.svg)](https://ifdian.net/a/handnote)

[![通过 Ko-fi 请我喝杯咖啡](assets/branding/support-kofi.svg)](https://ko-fi.com/handnote)

赞助完全自愿，不影响任何功能。反馈问题、改进翻译和贡献代码同样重要。支付在爱发电或 Ko-fi 网站上完成，HandNote 不收集支付信息。

## 许可

HandNote 自己的代码采用 [MIT](LICENSE) 许可。他人的作品保留各自的许可，**不**属于 HandNote 的 MIT 许可：`main.js` 内的 ONNX Runtime Web（MIT，© Microsoft Corporation）、`main.js` 内的中文笔画数据（Arphic Public License，见 `vendor/hanzi-mmah/`），以及可选下载的模型和字体（Apache-2.0、SIL OFL 1.1）。详情与许可全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

HandNote 是独立的社区插件，与 Obsidian、MyScript、Goodnotes、Xmind、Excalidraw、Microsoft 均无隶属、合作或背书关系。截图：Obsidian 桌面版 + HandNote 0.8.1，演示仓库（导入截图为 HandNote 0.9.0）；截图中的笔迹由脚本回放。
