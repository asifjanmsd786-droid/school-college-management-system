import { rm } from 'node:fs/promises';
for (const path of ['frontend/dist', 'backend/dist', 'node_modules']) { await rm(path, { recursive: true, force: true }); }
console.log('Cleaned generated build output.');
