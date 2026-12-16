import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { BUNDLED_SKILLS, disabledHelp, manifest } from '../dist/commands.js';
import { catalogHash } from '../dist/runtime/catalog.js';

const MAX_FILES = 200;
const MAX_BYTES = 4_194_304;
const MAX_CHARS = 400_000;
const cleanDist = process.argv.includes('--clean-dist');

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
const files = new Map([
  ['muchen-extension.json', JSON.stringify(extension, null, 2) + '\n'],
  ['SKILL.md', `---\nname: ${name}\ndescription: ${description}\n---\n\n${await read('market/guide.md')}`],
  ['package.json', JSON.stringify({ name, version, type })],
  ['dist/manifest.json', JSON.stringify({ ...metadata, catalog, commands: [] })],
]);

function formatMarketJs(sourcePath, code) {
  const shebang = code.startsWith('#!') ? code.slice(0, code.indexOf('\n') + 1) : '';
  const body = shebang ? code.slice(shebang.length) : code;
  const result = ts.transpileModule(body, {
    fileName: sourcePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      newLine: ts.NewLineKind.LineFeed,
      removeComments: true,
    },
  });
  const text = result.outputText.replaceAll('\r\n', '\n');
  const sourceFile = ts.createSourceFile(sourcePath, text, ts.ScriptTarget.ES2023, false, ts.ScriptKind.JS);
  const protectedLines = new Set();
  const markTemplate = node => {
    if (
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
      const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
      for (let line = startLine + 1; line <= endLine; line++) protectedLines.add(line);
    }
    ts.forEachChild(node, markTemplate);
  };
  markTemplate(sourceFile);
  const compacted = text
    .split('\n')
    .map((line, index) => (protectedLines.has(index) ? line : line.replace(/^( +)/, spaces => ' '.repeat(Math.ceil(spaces.length / 2)))))
    .join('\n');
  return shebang + compacted;
}

// Select compiled sources, not stale dist files, declarations or the developer's local settings.
for (const source of await readdir(join(root, 'src'), { recursive: true })) {
  if (!source.endsWith('.ts') || source.endsWith('.d.ts')) continue;
  const target = 'dist/' + source.replaceAll('\\', '/').replace(/\.ts$/, '.js');
  files.set(target, formatMarketJs(target, await read(target)));
}
const diskSkills = (await readdir(join(root, 'skills'), { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();
const expectedSkills = [...BUNDLED_SKILLS].sort();
if (diskSkills.length !== expectedSkills.length || diskSkills.some((skill, idx) => skill !== expectedSkills[idx])) {
  throw new Error(`Bundled skills mismatch: expected [${expectedSkills.join(', ')}], found [${diskSkills.join(', ')}]`);
}
for (const skill of diskSkills) {
  const path = `skills/${skill}/SKILL.md`;
  const content = await read(path);
  if (content.includes('\r\n')) {
    throw new Error(`Skill must use LF line endings: ${path}`);
  }
  const frontmatter = new RegExp(`^---\\nname: ${skill}\\ndescription: .+\\n---\\n`);
  if (!frontmatter.test(content)) {
    throw new Error(`Invalid skill frontmatter: ${path}`);
  }
  files.set(path, content);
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
if (files.size > MAX_FILES || bytes > MAX_BYTES || chars > MAX_CHARS) {
  throw new Error(`Market limits exceeded: ${files.size} files, ${bytes} bytes, ${chars} characters`);
}

// Refuse stray files in the upload directory instead of publishing or deleting them.
// With --clean-dist, only obsolete compiled dist/*.js files are pruned after verifying no symlinks exist.
await mkdir(output, { recursive: true });
if ((await lstat(output)).isSymbolicLink()) throw new Error('Unsafe market output path');
for (const item of await readdir(output, { recursive: true, withFileTypes: true })) {
  const path = join(item.parentPath, item.name).slice(output.length + 1).replaceAll('\\', '/');
  if (item.isSymbolicLink()) throw new Error(`Unexpected market symlink: ${path}`);
  if (!item.isDirectory() && !files.has(path)) {
    if (cleanDist && path.startsWith('dist/') && path.endsWith('.js')) {
      await unlink(join(item.parentPath, item.name));
      continue;
    }
    throw new Error(`Unexpected market file: ${path}`);
  }
}
for (const [path, content] of files) {
  const destination = join(output, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
}
const pct = ((chars / MAX_CHARS) * 100).toFixed(1);
console.log(`MC Work ${version}: ${files.size} files, ${bytes} bytes, ${chars} characters (${pct}% of ${MAX_CHARS}) — ${output}`);
if (chars > MAX_CHARS * 0.9) {
  console.warn(`WARNING: Market character usage is ${pct}% of the ${MAX_CHARS} limit.`);
}
