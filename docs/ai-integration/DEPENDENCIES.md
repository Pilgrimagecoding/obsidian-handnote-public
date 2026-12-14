# 依赖、授权与发布边界

`tools/headless` 独立安装并锁定依赖。`dist/dependencies.tsv` 列出构建时的运行依赖与 PDF.js的版本、许可和来源。下表前五项用于运行，PDF.js 在构建时复制选定资源，余项用于构建和检查。

| 包 | 本轮锁定版本 | 用途 | 声明许可 |
| --- | --- | --- | --- |
| @modelcontextprotocol/sdk | 1.32.2 | 官方 MCP 服务端与测试客户端，stdio | MIT |
| zod | 4.6.7 | 工具输入类型和参数检查 | MIT |
| playwright-core | 1.66.0 | 沙箱浏览器控制，不另行下载浏览器 | Apache-2.0 |
| image-size | 2.3.0 | 解码前核对内嵌图片类型与尺寸 | MIT |
| katex | 0.19.1 | 本地公式排版与 WOFF2 字体 | MIT |
| pdfjs-dist | 6.5.438 | 原始 PDF 视口渲染、旋转与文字层，使用本地 Worker | Apache-2.0，随附第三方资源声明 |
| esbuild | 0.28.2 | 构建 Node 入口和离线绘制脚本 | MIT |
| typescript | 6.0.3 | 编译检查 | Apache-2.0 |
| @types/node | 22.20.8 | Node 类型定义 | MIT |

PDF.js 由 Obsidian 的界面环境提供给插件，独立进程无法使用该实例。构建从锁定包中拷贝浏览器模块、Worker、CMap、标准字体、ICC 和图像解码资源，共 4,648,128 字节。未引入原生 Canvas 运行依赖，未打包 PDF 脚本沙箱和 QuickJS。许可证保留在 `dist/pdf` 各子目录。参见 [PDF.js 源码与许可证](https://github.com/mozilla/pdf.js)。发布前需复核字体及解码器的再分发要求，并持续跟进 PDF 解析器的安全更新。

## 分发前核对

- [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 使用本次实际安装的 v1 API。升级主版本前重跑 stdio 协商、参数和原生图片兼容性测试。
- 构建将 KaTeX CSS 和字体嵌入本地产物，并输出 `KATEX-LICENSE.txt` 和 `KATEX-FONTS-LICENSE.txt`。字体项目另见 [KaTeX fonts](https://github.com/KaTeX/katex-fonts/blob/master/LICENSE)。如要分发产物，应逐一核对相应版本的版权声明、第三方字体来源和 NOTICE，随包保留所需文件。系统字体只按名字请求，不打包或转售。Chrome 由用户单独安装。
