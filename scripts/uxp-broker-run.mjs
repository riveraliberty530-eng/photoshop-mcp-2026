import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createBroker } from '../src/uxp-broker.mjs';
import { connectionConfig } from '../src/uxp-client.mjs';
import { RUNTIME } from '../src/common.mjs';
const config = await connectionConfig();
const broker = createBroker({ token: config.token });
broker.server.on('error', () => process.exit(1));
broker.server.listen(Number(new URL(config.base_url).port), '127.0.0.1', async () => {
  await writeFile(path.join(RUNTIME, 'uxp-broker-process.json'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
});
