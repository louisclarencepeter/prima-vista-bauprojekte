import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const nestingGuard = `    if (depth > 100 && node.nodes) {
      throw new SyntaxError('Brace nesting depth exceeds 100');
    }
`;
const parsingGuard = `      if (stack.length > 100) {
        throw new SyntaxError('Brace nesting depth exceeds 100');
      }
`;

// Exact source hashes prevent an upstream update or unexpected bytes from receiving a stale patch.
export const backports = [
  {
    name: 'braces', version: '3.0.3', file: 'lib/parse.js',
    before: 'e572166565f15fa6ad9865ae49d678218e32aabfd1b3720f6d0d43d39800d310',
    after: '40230a312d548ef52ed84ad8b2ce76cf5319003f671d1c43948a63af34468a79',
    edits: [
      ["    if (value === CHAR_LEFT_PARENTHESES) {\n",
        "    if (value === CHAR_LEFT_PARENTHESES) {\n" + parsingGuard],
      ["    if (value === CHAR_LEFT_CURLY_BRACE) {\n",
        "    if (value === CHAR_LEFT_CURLY_BRACE) {\n" + parsingGuard],
    ],
  },
  {
    name: 'braces', version: '3.0.3', file: 'lib/compile.js',
    before: 'dc98f22eee3d511785d92a00758d5f0d48efed5f5813bdecc2de430c529b5c9f',
    after: 'f9d5af09c26814465e85119f3697c8e36a7827346fd2af1f16f5b7f1daf491e9',
    edits: [
      ['  const walk = (node, parent = {}) => {\n',
        '  const walk = (node, parent = {}, depth = 0) => {\n' + nestingGuard],
      ['output += walk(child, node);', 'output += walk(child, node, depth + 1);'],
    ],
  },
  {
    name: 'braces', version: '3.0.3', file: 'lib/expand.js',
    before: '41ccc196ebfa7b7781a634e721eb744e4e7bcb54cba427a7e3d6806a1b9e58f7',
    after: 'a8252ddb5a2fe69fcffd177bf3a269a07f6e5306a2ba7a96350c4ca6bacc472f',
    edits: [
      ['  const walk = (node, parent = {}) => {\n',
        '  const walk = (node, parent = {}, depth = 0) => {\n' + nestingGuard],
      ['walk(child, node);', 'walk(child, node, depth + 1);'],
    ],
  },
  {
    name: 'braces', version: '3.0.3', file: 'lib/stringify.js',
    before: '379f22d77bfa1478341ccd49c5e4267464aabcbba03558bab332aac23fc6f23a',
    after: '822304b44ddb7780c8019e475e645a1a4c3b69c964dff317d2983f72fd978344',
    edits: [
      ['  const stringify = (node, parent = {}) => {\n',
        '  const stringify = (node, parent = {}, depth = 0) => {\n' + nestingGuard],
      ['output += stringify(child);', 'output += stringify(child, {}, depth + 1);'],
    ],
  },
];

export function editSource(source, edits) {
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2) {
      throw new Error('Backport source fragment must occur exactly once');
    }
    source = source.replace(before, after);
  }
  return source;
}

const hash = (source) => createHash('sha256').update(source).digest('hex');

export function applyBackports(root, { check = false, omitDev = false } = {}) {
  const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
  const changes = [];
  let verified = 0;

  // Validate every locked copy and every source file before writing any patches.
  for (const backport of backports) {
    const copies = Object.entries(lock.packages).filter(([path]) =>
      path === `node_modules/${backport.name}` || path.endsWith(`/node_modules/${backport.name}`));
    if (copies.length === 0 && !omitDev) {
      throw new Error(`No locked ${backport.name} found; review and retire its backport`);
    }
    for (const [path, metadata] of copies) {
      const directory = resolve(root, path);
      if (!existsSync(directory) && omitDev && metadata.dev === true) continue;
      const installed = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8'));
      if (metadata.version !== backport.version || installed.version !== backport.version ||
        installed.name !== backport.name) {
        throw new Error(`Review the ${backport.name}@${backport.version} backport before changing versions`);
      }
      const file = resolve(directory, backport.file);
      const source = readFileSync(file, 'utf8');
      if (hash(source) === backport.after) {
        verified++;
        continue;
      }
      if (hash(source) !== backport.before) throw new Error(`Unexpected source bytes in ${file}`);
      if (check) throw new Error(`Missing security backport in ${file}; run npm ci with scripts enabled`);
      const patched = editSource(source, backport.edits);
      if (hash(patched) !== backport.after) throw new Error(`Backport output hash mismatch in ${file}`);
      changes.push({ file, patched });
      verified++;
    }
  }
  for (const { file, patched } of changes) writeFileSync(file, patched);
  return { verified, patched: changes.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const omitDev = process.env.NODE_ENV === 'production' ||
    (process.env.npm_config_omit || '').split(/\s+/).includes('dev');
  try {
    const result = applyBackports(root, { check: process.argv.includes('--check'), omitDev });
    console.log(`Development security backports: ${result.verified} files verified, ${result.patched} patched`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
