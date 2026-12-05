[English](README.md) | [简体中文](README.zh-CN.md)

# Photoshop MCP 2026

![A vector ellipse drawn inside Adobe Photoshop 2026](docs/screenshot.png)

![A second ellipse added to the same Photoshop document](docs/demo.gif)

Grok can see a live Photoshop document, change real layers, and check the pixels before the next step. Photoshop MCP 2026 is a local [Model Context Protocol](https://modelcontextprotocol.io) server for Adobe Photoshop 2026. It speaks stdio JSON-RPC to the running app, so type, masks, vectors, and layer order stay editable instead of collapsing into a flat export.

Open this repository in Grok and [`.grok/config.toml`](.grok/config.toml) registers the server. You can also add it with one command.

## Quick start

Windows, Adobe Photoshop 2026, and Node.js 18 or newer.

```powershell
npm install
node .\src\server.mjs --self-test
grok mcp add photoshop-mcp-2026 -- powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$PWD\scripts\launch-server.ps1"
```

The self-test stays inside the repository. It does not launch Photoshop. In Grok, call `photoshop_ping`, inspect the open document, then edit. Previews come back as `image_path`. Read that file, and crop close to 1:1 when you need edges, texture, or small type.

## What Grok edits in Photoshop

- Runs in the live Photoshop scripting engine and reports the running version.
- Addresses layers by stable IDs, including duplicate names and nested groups: inspect, select, restyle, transform, group, and reorder.
- Keeps type, vector shapes, Bézier paths, curves, masks, and smart filters editable.
- Writes a PNG or JPEG preview and returns its path.
- Exports PSD, PNG, JPEG, or TIFF, leaves existing files in place, and checks the file signature plus SHA-256.
- Still exposes the file, action, artboard, smart-object, selection, and generative tools from [`@alisaitteke/photoshop-mcp`](https://github.com/alisaitteke/photoshop-mcp) 1.7.38, with three safety patches on the imported modules.

Generative tools are listed with the rest. Whether Photoshop will run them depends on the signed-in Adobe account.

## Connect Grok

| Client | Config |
| --- | --- |
| Grok | [`.grok/config.toml`](.grok/config.toml) runs `node src/server.mjs` |
| Cursor | [`.cursor/mcp.json`](.cursor/mcp.json) |
| Other MCP clients | [`.mcp.json`](.mcp.json) |

The server name is `photoshop-mcp-2026`. Grok shows tools as `photoshop-mcp-2026__photoshop_ping` and the same prefix on every other tool. If a client starts outside the clone, point `args` at that clone's `src/server.mjs`.

Already using another Photoshop MCP server? Add this one under its own name. Two servers should not edit the same open document.

The optional UXP plugin ships in `uxp-plugin` with no connection token. On startup the server copies it into the local state directory and writes a random token that listens on `127.0.0.1`. Load that copy in Photoshop. Wait for the plugin heartbeat before calling neural filters.

## Repository

| Path | Role |
| --- | --- |
| `src/server.mjs` | MCP server |
| `src/` | Layer edits, previews, export, and the optional image round-trip |
| `vendor/photoshop-mcp/` | Upstream 1.7.38 modules this server imports, plus three patches and the MIT license |
| `uxp-plugin/` | UXP plugin source |
| `skills/photoshop-mcp-2026/` | Editing workflow for Grok |
| `scripts/launch-server.ps1` | Windows launcher |
| `tests/` | Unit tests that skip Photoshop, and optional live tests |

[Vendor patches](docs/vendor-patches.md) · [Native action format](docs/native-actions.md) · [Image channels and UXP](docs/image-channels.md)

`PHOTOSHOP_PATH` overrides Photoshop's location when it is not in the standard 2026 install directory. `PHOTOSHOP_MCP_STATE` chooses where tokens, previews, and logs live (by default under the user profile, outside this checkout). `PHOTOSHOP_MCP_IMAGE=path` is the default, so tool results stay small enough for Grok to read.

## Security & Privacy

Traffic stays on this machine: stdio to the server, then Photoshop on the local desktop. The repository has no API key. Save and export leave an existing file untouched unless the call passes `overwrite=true`. After a timeout, read the document again before sending another edit. An external image command stays off until both `PHOTOSHOP_MCP_EXTERNAL_PYTHON` and `PHOTOSHOP_MCP_EXTERNAL_SCRIPT` point outside this repository.

## License

Code added here is [MIT](LICENSE). `vendor/photoshop-mcp/` is Ali Sait Teke's `@alisaitteke/photoshop-mcp`, also MIT. That directory keeps its own `LICENSE` and copyright notice.
