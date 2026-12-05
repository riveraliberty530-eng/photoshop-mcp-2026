import { worker } from '../src/image-jobs.mjs';
await worker(process.argv[2]);
