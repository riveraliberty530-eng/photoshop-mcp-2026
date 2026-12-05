[English](README.md) | [简体中文](README.zh-CN.md)

# Photoshop MCP 2026

![Photoshop MCP 在 Photoshop 2026 里画出的矢量椭圆](docs/screenshot.png)

![继续添加第二个椭圆](docs/demo.gif)

https://github.com/riveraliberty530-eng/photoshop-mcp-2026

English: a local [Model Context Protocol](https://modelcontextprotocol.io) server that lets Grok, and any other MCP client, edit in Adobe Photoshop 2026. The server speaks stdio JSON-RPC. It keeps the upstream [`@alisaitteke/photoshop-mcp`](https://github.com/alisaitteke/photoshop-mcp) 1.7.38 tool set, pins three small safety patches, and adds precise layer, preview, and export tools. State, preview files, and the UXP connection token stay outside the git checkout. This repository contains no API key, password, or private key.

Photoshop MCP 2026 给 Grok 和其他 MCP 客户端用。Agent 可以查看真实文档和图层编号、做可编辑修改、读取预览文件，并导出经过签名检查的 PSD 或图片。控制只发生在本机 Photoshop 里。`vendor/photoshop-mcp/` 来自 Ali Sait Teke 的上游包 [@alisaitteke/photoshop-mcp](https://github.com/alisaitteke/photoshop-mcp) 1.7.38，该目录保留上游 MIT 许可证。

这个公开副本不会改写已经装好的 Photoshop MCP，也不会读取别的程序的配置。

## 它能做什么

- 在真实的 Photoshop 脚本引擎里往返，返回正在运行的版本，而不是安装目录上的年份。
- 按稳定图层编号检查、选择、改属性、变换、分组和移动，包括同名和嵌套图层。
- 可编辑文字、矢量形状、贝塞尔路径、曲线、蒙版和智能滤镜。
- 预览写成 PNG 或 JPEG，结果里给出 `image_path`。需要看边缘、材质或小字时，把范围收成接近 1:1 的局部。
- 导出 PSD、PNG、JPEG、TIFF。默认不覆盖已有文件，并检查文件签名和 SHA-256。
- 可选的 UXP 伴随插件，以及由当前聊天自己的生图工具完成的往返。

上游原有的文件、动作、画板、智能对象、选区和生成式工具仍然注册在同一个服务里。生成式功能是否真的可用，取决于 Photoshop 账号、额度和网络，不能从工具存在推断。

## 环境

- Windows，Adobe Photoshop 2026。验收时的应用版本是 27.x。
- Node.js 18 或更新版本。Grok 直接调用系统里的 `node`。
- 可选：Python 3 和 Pillow，只在导入生成图、核对像素时需要。`pip install pillow`
- 可选环境变量：
  - `PHOTOSHOP_PATH`：`Photoshop.exe` 的绝对路径。未设置时使用 `C:\Program Files\Adobe\Adobe Photoshop 2026\Photoshop.exe`。
  - `PHOTOSHOP_MCP_STATE`：令牌、预览、任务和日志目录。默认是 `%LOCALAPPDATA%\photoshop-mcp-2026`。
  - `PHOTOSHOP_MCP_IMAGE`：默认 `path`。预览只给出 `image_path`。设为 `inline` 时同时返回图片块。
  - `PHOTOSHOP_MCP_PYTHON`：运行 `scripts/image-info.py` 的 Python。未设置时用 `python` 或 `python3`。
  - `PHOTOSHOP_MCP_EXTERNAL_PYTHON` 和 `PHOTOSHOP_MCP_EXTERNAL_SCRIPT`：可选的外部改图命令。两个值都必须是仓库目录之外的绝对路径。不设置时，这条通道保持关闭，仓库里也没有任何密钥。

## 安装

在仓库根目录执行：

```powershell
npm install
node .\src\server.mjs --self-test
```

自检只跑单元测试和公开文件扫描，不打开 Photoshop，也不写令牌到仓库里。

## 接到 Grok

在本仓库目录打开 Grok 时，会读取 [`.grok/config.toml`](.grok/config.toml)。也可以显式添加：

```powershell
grok mcp add photoshop-mcp-2026 -- powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$PWD\scripts\launch-server.ps1"
```

服务器名是 `photoshop-mcp-2026`。Grok 里的工具名是 `photoshop-mcp-2026__photoshop_ping` 这种形式。先调用 ping 和文档检查，再改图层。预览请读返回的 `image_path`。

Cursor 使用 [`.cursor/mcp.json`](.cursor/mcp.json)。其他客户端使用 [`.mcp.json`](.mcp.json)。如果客户端不从仓库目录启动，把 `src/server.mjs` 换成克隆后的绝对路径。

已经配置过别的 Photoshop MCP 时，保留原来的那一项。把这一份加成另一个服务器名即可，不要让两份同时改同一个打开的文档。

## UXP 插件

服务启动后，把 `uxp-plugin` 复制到状态目录，并只在那里写入 `connection.js`。令牌是随机的，只监听 `127.0.0.1`。仓库里的插件源码不包含令牌。

Photoshop 里加载的是状态目录中的那份插件，而不是仓库目录。插件心跳成功之前，不要把神经滤镜当成可用。本仓库不切换 Photoshop 开发模式，也不登录 Adobe。

## 使用边界

保存和导出默认不覆盖已有文件。`overwrite=true` 只是执行参数，不代表已经获得同意。

超时之后结果未知。先成功读取状态，再继续编辑，不要自动重放。批处理里的文件和文档生命周期动作会被拒绝，因为历史无法撤销它们的外部效果。

本机锁只协调这一份服务的多个实例。别的桥和手工操作不在这把锁里。

外部改图命令由使用者自己提供。它的标准输入约定是：`status`、`diagnose` 和 `edit --image --prompt-file --session`，成功时向标准输出打印 JSON，其中 `edit` 要包含结果图片的 `output` 绝对路径。失败或超时时不要自动再提交一次。

## 仓库里有什么

| 路径 | 作用 |
| --- | --- |
| `src/server.mjs` | MCP 服务 |
| `src/` | 精确编辑、预览、导出和可选生图往返 |
| `vendor/photoshop-mcp/` | 上游 1.7.38 里本服务实际导入的运行模块，含三处补丁和 MIT 许可 |
| `uxp-plugin/` | 不含令牌的 UXP 插件源码 |
| `skills/photoshop-mcp-2026/` | 给 Grok 的编辑流程 |
| `.grok/config.toml` | 在本仓库目录打开 Grok 时加载 |
| `scripts/launch-server.ps1` | Windows 启动器 |
| `tests/` | 不打开 Photoshop 的单元测试，以及可选的实机测试 |

上游补丁见 [docs/vendor-patches.md](docs/vendor-patches.md)。原生命令格式见 [docs/native-actions.md](docs/native-actions.md)。生图和 UXP 见 [docs/image-channels.md](docs/image-channels.md)。

## 许可

本仓库新增部分使用 [MIT](LICENSE)。`vendor/photoshop-mcp/` 是 Ali Sait Teke 的 `@alisaitteke/photoshop-mcp`，同样为 MIT，版权声明保留在该目录的 `LICENSE`。
