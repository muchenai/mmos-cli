import { copyFile, chmod } from 'node:fs/promises';
await copyFile(new URL('../src/manifest.json', import.meta.url), new URL('../dist/manifest.json', import.meta.url));
await chmod(new URL('../dist/main.js', import.meta.url), 0o755);
