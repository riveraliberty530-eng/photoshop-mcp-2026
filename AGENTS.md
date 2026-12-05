# Photoshop MCP 2026

Use the MCP server named `photoshop-mcp-2026` from this repository. Do not retarget an existing Photoshop MCP installation, and do not read or commit credentials.

Source and tests are in `src/` and `tests/`. The pinned upstream package is in `vendor/photoshop-mcp/`. Record any further vendor patch in `docs/vendor-patches.md`.

Use English for code and Chinese or bilingual text for user documentation. Never test destructive operations on user documents. Live tests create their own scratch documents and must remove only those. A tool returning success is insufficient: verify IDs, native descriptors, image files, and exported PSD readback.

State, tokens, previews, and image jobs belong in `PHOTOSHOP_MCP_STATE` or `%LOCALAPPDATA%\photoshop-mcp-2026`, never in git. Run `npm test` after source changes. Run `node tests/live.mjs` only when Photoshop 2026 is open and the user has asked for a live check.
