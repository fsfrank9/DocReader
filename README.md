# 纸间 · Leaf

把时间留给阅读。

一个为 Windows、MacBook、iPhone、iPad 和安卓手机设计的文档阅读器：网页版随开随用，Windows、Mac 和安卓另有 App，直接打开和保存设备上的文件。打开文件即可阅读，也能新建和编辑文档；简洁的纸张界面搭配适合长文的排版。

**网页版：** 部署到你自己的 Cloudflare 账号即可使用，步骤见下文「[部署到 Cloudflare Workers](#部署到-cloudflare-workers)」。不想部署的话，也可以直接用 Windows、Mac 或安卓 App。

## 阅读

- TXT / TEXT / LOG 保留原始换行、空行和缩进。
- Markdown（MD / MARKDOWN / MDOWN）展示标题、列表、引用、表格、代码高亮、任务列表、脚注和数学公式。
- PDF 保留原始分页、文字、图片与表格；支持翻页、页码跳转、缩放（网页版和触屏上也可双指缩放）、适合页宽、搜索与目录，并记住阅读位置。
- DOCX 按标题、段落、列表、表格与内嵌图片重新排版；HTML / HTM 按文档结构阅读。
- EPUB 按电子书章节顺序阅读，支持目录、正文、内嵌图片和书内链接（不支持 DRM）。
- XLSX 按工作表显示单元格、行列编号、合并单元格、常用数字/日期格式和公式缓存值，不重新计算公式。
- PPTX 按幻灯片显示常见文本、形状、图片与表格；复杂图表、SmartArt、动画和版式可能与 PowerPoint 不同。
- RTF 支持常见富文本样式、段落、旧编码、简单表格与 PNG/JPEG 图片。
- JSON 格式化高亮；CSV / TSV 展示为表格。
- 自动识别常见文本编码，也可手动选择 UTF-8、UTF-16、GB18030、Big5 等编码。
- 文档目录、文内搜索、阅读进度与阅读样式设置。
- 文档与阅读记录保存在当前设备的浏览器中；各台设备分别管理自己的书架。
- 首次联网打开并完成缓存后，可离线使用阅读器和已导入的文档。

## 新建、编辑与书架

- 点击「新建文档」创建空白 Markdown 或 TXT，填写名称后直接开始写。
- 点击工具栏的「编辑」修改文本类文档；Markdown 提供标题、加粗、列表、引用、代码和链接快捷按钮。
- 修改会自动保存到当前设备；也可点击「保存」或按 `Ctrl / ⌘ + S`。「查看排版」会保存并回到阅读视图。
- DOCX、EPUB、XLSX、PPTX、RTF 可以创建可编辑的 TXT 副本，原文件继续保留；PDF 为只读。
- 「下载文档」导出当前保存的版本。网页版导入到书架后的修改不会直接改写设备上的源文件（桌面版会，见下文）。
- 书架支持收起与展开，并记住状态；每份文档右侧的移除按钮可直接将其移出书架，并提供短暂的撤销入口。

## 安装为 App

| 设备 | 安装方式 |
| --- | --- |
| Windows | 用 Edge 或 Chrome 打开网页，在浏览器菜单中选择安装此应用。 |
| MacBook | Safari 的“文件 → 添加到程序坞”，或使用 Chrome 的安装功能。 |
| iPhone / iPad | Safari 打开网页，点“分享 → 添加到主屏幕”。 |

## Windows 和 Mac 桌面版

在 [Releases](https://github.com/fsfrank9/DocReader/releases/latest) 下载 `leaf-windows-x64-setup-*.exe` 或 `leaf-macos-universal-*.dmg`（Apple 芯片和 Intel 通用）。桌面版和网页版界面相同，区别在于文档就是电脑上的文件：

- 双击文档、右键「打开方式」或拖到程序图标上即可用纸间打开；Markdown 和 EPUB 安装后可选为默认程序。
- 编辑后直接保存回原文件；其他程序改了这个文件，纸间会自动重新读取。新建文档时选择保存位置。
- 「添加文件夹…」把文件夹里的文档都放进书架，每次启动重新扫描；从书架移除不会删除文件。
- 「新建窗口」同时看多份文档；文档里的相对链接会打开旁边的文件，网页链接用浏览器打开。
- 「检查更新」从 GitHub 下载新版本；不方便联网时，可在 Releases 下载 `leaf-update-windows-*.zip` 或 `leaf-update-macos-*.zip`，用「用更新包升级…」安装。两种方式都会先校验签名。

桌面版目前没有付费的代码签名：Windows 第一次打开可能提示「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」；Mac 可能提示无法验证开发者，到「系统设置」→「隐私与安全性」底部点「仍要打开」。去掉这些提示需要 Apple Developer 账号（每年 99 美元，用于签名和公证）和 Windows 代码签名证书。

## 安卓版

在 [Releases](https://github.com/fsfrank9/DocReader/releases/latest) 下载 `leaf-android-arm64-*.apk`，在手机上点开安装（Android 7 及以上）。第一次安装时，系统可能要求允许浏览器或文件管理器「安装未知应用」。界面和网页版相同：

- 在其他 App 里用「打开方式」或「分享」选纸间即可打开文档。
- 在纸间里「打开文档」选的文件会留在原处，编辑后直接保存回原文件。其他 App 交过来的文档，如果对方不允许纸间长期访问（微信、邮件等通常如此），纸间会把副本放进书架，修改保存在副本里，可以用「另存为…」存回手机。
- 右上角「…」里的「检查更新」从 GitHub 下载新版本，交给系统安装；第一次更新要允许纸间「安装未知应用」一次。也可以直接下载新的 APK 点开覆盖安装。
- 安卓版暂时没有「添加文件夹」和多窗口。

谷歌从 2026 年 9 月起在部分国家要求安卓 App 的开发者做身份验证，计划 2027 年起覆盖全球。到时安装未验证开发者的 App 要先走一次系统的「高级安装」流程，或者由开发者注册免费的有限分发账号。

## 本地开发

使用 Node.js 22.13+，建议 Node.js 24 LTS。

```bash
npm ci
npm run dev
```

生产构建：

```bash
npm run build
npm run preview
```

桌面版用 [Tauri 2](https://tauri.app)，代码在 `src-tauri/`，另外需要 [Rust](https://rustup.rs) 和 [Tauri 的系统依赖](https://tauri.app/start/prerequisites/)：

```bash
npm run desktop        # 开发窗口
npm run desktop:build  # 在当前系统打包
```

安卓版的工程在 `src-tauri/gen/android/`（打开文档、保存和更新在 `LeafPlugin.kt`），需要 Android SDK、NDK 和 JDK 17 以上，再用 `npx tauri android dev` 或 `npx tauri android build --apk --target aarch64`。正式的安装包由 GitHub Actions 构建并签名。

## 部署到 Cloudflare Workers

本仓库不提供公共的在线地址。想用网页版，请部署到你自己的 Cloudflare 账号：

1. Fork 本仓库。
2. 在 Cloudflare 控制台新建一个 Worker，用 Workers Builds 连接你 fork 的仓库，按下表填写。Worker 名称默认是 `cloudflare.config.ts` 里的 `docreader`，可以改成你自己的。
3. 之后每次推送到 `main` 都会自动部署，地址显示在你的 Cloudflare 控制台里。

| 设置 | 值 |
| --- | --- |
| 仓库 | 你 fork 的仓库 |
| 生产分支 | `main` |
| 根目录 | `/` |
| 构建命令 | `npm run build` |
| 部署命令 | `npm run deploy` |

配置位于 `cloudflare.config.ts`，使用 Cloudflare CLI `cf` 和 Cloudflare Vite 插件。静态文件、安装清单与离线缓存统一构建到 `.cloudflare/output/v1/workers/default/assets`；`npm run deploy` 发布已经构建的产物。

在已经登录 Cloudflare 的开发环境中，也可以手动部署：

```bash
npm run build
npm run deploy
```

## 技术

React、Vite、Cloudflare Workers Static Assets、IndexedDB、Markdown-it、KaTeX、Highlight.js、PDF.js 与 PWA；桌面版用 Tauri 2。文档解析在本机完成。

## 自动发布版本

每次推送到 `main`，GitHub Actions 的 **Publish release** 都会构建网页版、Windows 版、Mac 版和安卓版，并自动发布一个新的 [GitHub Release](https://github.com/fsfrank9/DocReader/releases)。Cloudflare 继续独立负责网页部署。

- 版本号为 `package.json` 的前两位加 `main` 的提交数，例如 `1.3.512`，保证每个版本都比上一个新。标签就是 `v` 加版本号（例如 `v1.3.512`），固定指向本次构建的提交；安装包文件名也带着这个标签。
- 各平台互不等待：第一个打好的 App 会把版本发布出去，其他平台打好一个补上一个。某个平台失败或排不到机器时，别的平台照常发布和更新；在 Actions 页面重新运行这次工作流，只会补上缺的平台。
- App 按平台各看各的 `latest-windows.json`、`latest-darwin.json`、`latest-android.json`。新版本里还没有某个平台的安装包时，这个平台的文件仍指向它上一个能下载的版本，所以「检查更新」不会提示下载还不存在的安装包。`latest.json` 留给 1.3.14 及更早的桌面版和安卓版，其中 Windows 和 Mac 要等两边都打好才一起更新。
- 每个版本附带 `leaf-web-*.zip`、两个桌面版安装包、安卓版 `leaf-android-arm64-*.apk`、更新包 `leaf-update-windows-*.zip` 和 `leaf-update-macos-*.zip`、上面这些在线更新用的文件、`SHA256SUMS` 和 GitHub 自动提供的源码压缩包。网页压缩包可部署到静态网站服务的根目录。
- PR 预览包是下一个正式版的预发布版，例如 `1.3.513-pr.4.2`，所以合并后的正式版总能更新它。
- 安卓版用同一个版本号，另有一个只增不减的内部编号（提交数乘 100 再加两位），系统靠它判断新旧。
- 本仓库分支发起的 Pull Request 会把桌面版和安卓版放进草稿版本 `preview-pr-编号` 供试用，关闭 Pull Request 后自动删除。
- 构建产物直接上传到 Release，不使用 Actions 构件存储；只用 Actions 缓存加快 Rust 编译。公开仓库使用 GitHub 自带的运行器不计费。
- 同一个提交重复运行会复用已发布的版本，只构建其中还缺的平台。也可以在 Actions 页面手动运行该工作流。
- 每个版本保存应用代码与构建产物；书架文档继续保存在各设备上。

### 开启 App 更新

更新包用一把私钥签名，桌面版只安装签名对得上的更新。安卓版的签名钥匙也由同一个 Secret 算出，安卓只允许同一把钥匙签名的新版本覆盖安装。这把钥匙由一个仓库 Secret 生成：构建时用它算出同一对钥匙，私钥只在构建步骤里用，不打印、不上传，公钥编进 App。没有设置时照常构建，只是关闭更新。设置一次即可：

1. 准备一串至少 32 位的随机字符，用密码管理器生成就行（比如 64 位、字母加数字）。
2. 仓库 **Settings → Secrets and variables → Actions → Secrets**，点 **New repository secret**：名字填 `LEAF_UPDATER_SECRET`，内容贴这串字符。
3. 这串字符另外妥善保存。丢了或者改了，已安装的桌面版就认不出新的更新，只能手动重装新版本；安卓版要先卸载再装新版本（书架里的副本会一起删掉）。
