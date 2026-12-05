# 生图往返与 UXP

默认使用当前聊天自己的生图工具。外部命令是可选项，未配置时不会发起请求，也不会从本仓库读取密钥。

## 当前聊天的生图工具

这是给 Grok 和其他带生图能力的客户端用的通道。本机服务不能代替聊天去调用那个工具。

1. `photoshop_prepare_ai_edit`，`provider` 用 `chat_builtin`，并传入真实的 `document_id`、范围和修改要求。这一步只导出上下文。
2. 读取返回的 `input_path`。
3. 用当前聊天实际可用的生图工具编辑这张图。把它当作编辑对象，而不是松散的风格参考。
4. 把结果保存到本地，看图检查，再调用 `photoshop_ai_import_result`，传入 `job_id` 和结果路径。

当前聊天没有生图工具时，就停在准备结果上，不要改走另一条会付费的通道。

## 可选的外部命令

只有同时设置了 `PHOTOSHOP_MCP_EXTERNAL_PYTHON` 和 `PHOTOSHOP_MCP_EXTERNAL_SCRIPT`，并且两个路径都是绝对路径、位于本仓库之外时，`provider: external` 才可用。

1. `photoshop_prepare_ai_edit`。
2. `photoshop_ai_start_external` 只提交一次。
3. `photoshop_ai_job_status` 查看状态。重复 start 不会重发。超时或含糊失败标为结果未知。
4. 看图之后再 `photoshop_ai_import_result`。

命令约定：

- `status` 和 `diagnose` 向标准输出打印 JSON，至少包含 `configured`。
- `edit --image <绝对路径> --prompt-file <绝对路径> --session <id>` 成功时打印 JSON，包含结果图片的 `output` 绝对路径。

状态结果不回传地址、密钥或命令原文。

## 原图保护

- `document` 使用整个文档或给定矩形。
- `layer` 按图层编号导出，并保留画布位置。
- `selection` 捕获真实选区，包括非矩形轮廓。准备过程不应留下临时通道。
- 导回前核对源历史状态和像素哈希。生成期间源图变了，就拒绝导入。
- 结果尺寸可以不同。默认 `contain` 按比例放进区域。`stretch` 会改变比例，只在明确要求时使用。
- 导入为新的智能对象，并用原来的选区或区域蒙版限制可见内容。同一结果不能导入第二次。

## UXP 与神经滤镜

通信只监听 `127.0.0.1`，使用状态目录里的随机令牌。只有插件心跳才算连通。每个神经滤镜单独记录结果。连接成功不等于滤镜可用。

令牌写在状态目录的 `uxp-plugin/connection.js`，不要提交，也不要复制到聊天里。仓库中的 `uxp-plugin/` 只有插件源码。

神经滤镜入口包括磨皮、色调协调、景深模糊、放大和上色。Photoshop 仍可能因为命令、模型或账号条件拒绝执行。把实际错误报出来。

## 状态目录

预览、任务、日志和令牌默认在 `%LOCALAPPDATA%\photoshop-mcp-2026`。可以用 `PHOTOSHOP_MCP_STATE` 改到别的目录。不要把这个目录放进 git。
