# Vendor modifications

Upstream: `@alisaitteke/photoshop-mcp@1.7.38`, npm archive SHA-512 `kAHhelu5ZkbLx/eeL0txo+mxw/utfPNUykbtUA+KSwCSs5DmW95OhKZilLEskPPugaY7NPFbFZ1oVzyhECZVvw==`. `vendor/photoshop-mcp/` keeps the MIT license and only the compiled modules the stdio server imports. The upstream web UI, examples, source maps, and type declarations are not included.

Three intentional changes to the pinned compiled distribution:

- `dist/api/photoshop-api.js`: suppressed `confirm()` returns false. A suppressed Photoshop script prompt must not silently approve an operation.
- `dist/core/document-target.js`: a positive document ID fails if no document is open. A stale target must never silently become an unpinned edit.
- `dist/api/photoshop-api.js`: verify the actual COM application's install directory before any tool script executes. A registry ProgID pointing at another Photoshop version must fail instead of editing that application's documents.

Additional behavior lives in the separate local extension: whole-tool cross-process serialization, schema validation, truthful runtime/capability reports, privacy-preserving call logs, timeout inspection, and protected legacy save destinations. WindowsExecutor.execute is overridden at runtime to await the bounded cscript child instead of releasing the operation lock on an earlier promise timeout. A killed COM caller does not prove a Photoshop operation stopped; inspection is required after such timeouts.

Install runtime dependencies with npm in this repository. Do not modify another Photoshop MCP installation to use this copy.
