# Native Action Manager JSON

`photoshop_execute_native_actions` uses Photoshop's native `executeAction`, not a replacement bridge. Every request requires a real positive `document_id`; optionally give `layer_id`. Up to 100 actions are grouped in one history step. Ordinary errors report the failing action index and attempt to restore the starting history state. Timeout outcomes are unknown. External effects from arbitrary native commands cannot generally be reversed.

`event` and descriptor keys accept string IDs, or `char:` followed by exactly four characters for legacy char IDs. Read typed native values with `photoshop_get_native_descriptor` before changing undocumented settings. Descriptor inspection does not prove a command is executable. This codec is similar to ActionJSON but is not a complete implementation of UXP `batchPlay` syntax.

| Value | JSON representation |
| --- | --- |
| Boolean/string/integer | Standard JSON value |
| Floating point | Number, or `{ "$type": "double", "value": 2 }` to preserve native double typing |
| Unit number | `{ "$type": "unit", "unit": "pixelsUnit", "value": 10 }` |
| Enumeration | `{ "$type": "enum", "enum": "blendMode", "value": "normal" }` |
| Nested object | `{ "_obj": "RGBColor", "red": 255, "green": 0, "blue": 0 }` |
| Inspected nested object | `{ "$type": "object", "class": "RGBColor", "value": { "red": 255 } }` |
| List | JSON array of supported values |
| Reference | `{ "$type": "reference", "items": [{ "form": "identifier", "class": "layer", "value": 123 }] }` |
| Class | `{ "$type": "class", "value": "layer" }` |
| File alias | `{ "$type": "alias", "path": "C:\\absolute\\input.png" }` |
| Binary data | `{ "$type": "raw", "hex": "0001ff" }` |

Reference forms: `identifier`, `index`, `name`, `offset`, `property`, `enumerated`, `class`. Reference items are ordered from the immediate target towards its container. Enumeration references also need `enum`. Numeric IDs must come from the current session. The illustrative layer ID 123 above is not a real target.

Example descriptor for changing a specific layer name:

```json
{
  "event": "set",
  "descriptor": {
    "null": {
      "$type": "reference",
      "items": [{ "form": "identifier", "class": "layer", "value": 123 }]
    },
    "to": { "_obj": "layer", "name": "Texture correction" }
  }
}
```

Use dedicated file, document, and verified-export tools for saves, opening, closing and duplication. Common lifecycle event IDs are rejected by the native batch tool because history cannot undo their external effects. This is an operational protection, not a security boundary around all possible Photoshop actions or custom JSX. Descriptors deeper than 16 nested objects and large raw blobs are explicitly marked truncated on inspection; truncated values cannot be round-tripped unchanged. Large native integers have JavaScript's safe-integer limitations.

Native command preconditions still apply. For example, this Photoshop build rejects an Action Manager opacity set on a hidden layer; the bridge reports that failure and rolls back instead of silently revealing it. Use `photoshop_set_layer_properties_by_id` for hidden-layer properties, or deliberately make the layer visible before an action that requires visibility. Set the batch-level `layer_id` when commands require an active layer.

Adobe's [ActionJSON/batchPlay documentation](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/batchplay/) explains the underlying command model; the current local transport remains ExtendScript. A future UXP connection must also obey Adobe's [modal execution rules](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/executeasmodal/).
