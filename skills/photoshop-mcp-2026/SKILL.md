---
name: photoshop-mcp-2026
description: Edit artwork in Adobe Photoshop 2026 through the photoshop-mcp-2026 MCP server. Use when the user asks Grok or another MCP client to inspect, retouch, typeset, or export a Photoshop 2026 document from this repository. Do not use it to replace a different Photoshop bridge the user already selected.
---

# Photoshop MCP 2026

Use the `photoshop-mcp-2026` MCP server. In Grok, call tools as `photoshop-mcp-2026__<tool>`, for example `photoshop-mcp-2026__photoshop_ping` and `photoshop-mcp-2026__photoshop_inspect_document`.

Preview tools return `image_path`. Read that file. Use a smaller region when a detail needs a 1:1 look. Do not ask for inline base64 unless the file cannot be read.

## Working loop

1. Call `photoshop_ping` once. Then read the open documents and pin the real `document_id`.
2. Call `photoshop_inspect_document` and keep the returned layer IDs. Do not invent IDs or reuse IDs from an older session.
3. If the document is an existing user file, duplicate it or save a new PSD before destructive edits. Prefer adjustment layers, masks, editable type, vector shapes, and Smart Objects.
4. After a meaningful change, read a full preview and the specific 1:1 regions that can hide defects: edges, texture, small type, and highlights.
5. Export with `photoshop_export_verified`. A success flag is not enough; read the exported file and its reported signature.

## Image edits from chat

`photoshop_prepare_ai_edit` with `provider: chat_builtin` only exports the source. Read `input_path`, edit that image with the image tool available in this chat, inspect the result, then call `photoshop_ai_import_result`. Do not switch to `provider: external` unless the user configured that command and asked for it. Never resubmit an unclear request.

`photoshop_get_ai_channels` reports a live UXP heartbeat and per-filter records. A listed filter is not evidence that it ran.

## Safety

- Do not overwrite an existing file unless the user has agreed. `overwrite=true` is only an argument.
- After a timeout, call `photoshop_get_state` or `photoshop_inspect_document` before any further edit. Do not replay the timed-out action.
- Do not put tokens, passwords, or the state directory into the repository or the chat.
- This server does not coordinate other Photoshop bridges or manual edits. Avoid driving the same document from two servers at once.
