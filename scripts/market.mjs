import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disabledHelp, manifest } from '../dist/commands.js';
import { catalogHash } from '../dist/runtime/catalog.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'build', 'mc-work');
const read = path => readFile(join(root, path), 'utf8');
const { version, type, bin } = JSON.parse(await read('package.json'));
const name = 'mmos-cli';
const description = 'MMOS 经营管理工具。按员工授权查询和办理项目、审批、财务、人事等业务。';
const extension = {
  kind: 'cli', name, description, version,
  cli: { command: name, entry: bin[name], minNode: '22.0.0' },
};
const { commands, ...metadata } = manifest;
const ids = commands.map(command => command.command_id);
if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Invalid command IDs');
const catalog = { ids, sha256: catalogHash(commands), disabledHelp };
// MMOS2.0 fb7a4b25 and the previous three snapshots only differ in output schemas.
// Pin full hashes to this contract so a future sync cannot inherit compatibility silently.
if (catalog.sha256 === 'e7c11d7e4360d4c68c32caaec704b94edf5afe8c21343436e6877489a9339e15') {
  catalog.compatibleSha256 = [
    '9d62d7d0fb478cac7985ce54ed275a205a191bc1142204ce13f6ba9198335832', // 94989c1e
    '0981dde8f0d2a15d747593298b81a7a9b4f7aa151f1fcb8347fb194dc829df78', // fea7bd54
    'b1054255f1b154a4b663852f593ac1358241f7a8a9b0429ffd868c1eaf08d05f', // 9720f131
  ];
}
const files = new Map([
  ['muchen-extension.json', JSON.stringify(extension, null, 2) + '\n'],
  ['SKILL.md', `---\nname: ${name}\ndescription: ${description}\n---\n\n${await read('market/guide.md')}`],
  ['package.json', JSON.stringify({ name, version, type })],
  ['dist/manifest.json', JSON.stringify({ ...metadata, catalog, commands: [] })],
]);

// Select compiled sources, not stale dist files, declarations or the developer's local settings.
for (const source of await readdir(join(root, 'src'), { recursive: true })) {
  if (!source.endsWith('.ts') || source.endsWith('.d.ts')) continue;
  const target = 'dist/' + source.replaceAll('\\', '/').replace(/\.ts$/, '.js');
  files.set(target, await read(target));
}
for (const skill of await readdir(join(root, 'skills'))) {
  const path = `skills/${skill}/SKILL.md`;
  files.set(path, await read(path));
}
if (!files.has(extension.cli.entry)) throw new Error('Missing CLI entry');

let bytes = 0;
let chars = 0;
for (const [path, content] of files) {
  const length = Buffer.byteLength(content);
  if (length > 1_048_576 || path.length > 200 || path.split('/').length > 8) throw new Error(`Market limit exceeded: ${path}`);
  bytes += length;
  chars += content.length;
}
if (files.size > 200 || bytes > 4_194_304 || chars > 400_000) {
  throw new Error(`Market limits exceeded: ${files.size} files, ${bytes} bytes, ${chars} characters`);
}

// Refuse stray files in the upload directory instead of publishing or deleting them.
await mkdir(output, { recursive: true });
if ((await lstat(output)).isSymbolicLink()) throw new Error('Unsafe market output path');
for (const item of await readdir(output, { recursive: true, withFileTypes: true })) {
  const path = join(item.parentPath, item.name).slice(output.length + 1).replaceAll('\\', '/');
  if (item.isSymbolicLink() || (!item.isDirectory() && !files.has(path))) throw new Error(`Unexpected market file: ${path}`);
}
for (const [path, content] of files) {
  const destination = join(output, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
}
console.log(`MC Work ${version}: ${files.size} files, ${bytes} bytes, ${chars} characters — ${output}`);
