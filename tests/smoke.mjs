import { connect, body } from './client.mjs';
const session = await connect();
try {
  const { tools } = await session.client.listTools();
  console.log(JSON.stringify({ tool_count: tools.length, extension_tools: tools.filter(x => /by_id|advanced|verified|region|inspect|native|bezier|vector_shape|curves_adjustment|mask_properties|document_guides|histogram|duplicate_document|layer_group|path_to_selection|select_polygon/.test(x.name)).map(x => x.name) }));
  console.log(JSON.stringify({ ping: body(await session.call('photoshop_ping')) }));
  console.log(JSON.stringify({ state: body(await session.call('photoshop_get_state', { document_id: null })) }));
  console.log(JSON.stringify({ capabilities: body(await session.call('photoshop_get_capabilities')) }));
} finally { await session.close(); }
