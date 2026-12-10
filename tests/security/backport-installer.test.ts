import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyBackports, backports, editSource } from '../../scripts/dependency-backports.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
let fixture: string;

function writeJson(path: string, value: object) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function installCopies(prefix = 'node_modules') {
  const packages: Record<string, { name: string; version: string; dev: boolean }> = {};
  for (const backport of backports) {
    const path = `${prefix}/${backport.name}`;
    packages[path] = { name: backport.name, version: backport.version, dev: true };
    writeJson(join(fixture, path, 'package.json'), packages[path]);
    const file = join(fixture, path, backport.file);
    mkdirSync(dirname(file), { recursive: true });
    let original = readFileSync(join(root, 'node_modules', backport.name, backport.file), 'utf8');
    if (hash(original) === backport.after) {
      original = editSource(original, backport.edits.map(([before, after]: string[]) => [after, before]));
    }
    expect(hash(original)).toBe(backport.before);
    writeFileSync(file, original);
  }
  return packages;
}

describe('reproducible development dependency backports', () => {
  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'prima-vista-backports-'));
    writeJson(join(fixture, 'package-lock.json'), { packages: installCopies() });
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  it('applies exact patches, then verifies them without rewriting files', () => {
    expect(applyBackports(fixture)).toEqual({ verified: 4, patched: 4 });
    expect(applyBackports(fixture)).toEqual({ verified: 4, patched: 0 });
    expect(applyBackports(fixture, { check: true })).toEqual({ verified: 4, patched: 0 });
    for (const patch of backports) {
      expect(hash(readFileSync(join(fixture, 'node_modules', patch.name, patch.file), 'utf8')))
        .toBe(patch.after);
    }
  });

  it('detects installs with lifecycle scripts disabled without applying patches', () => {
    expect(() => applyBackports(fixture, { check: true })).toThrow(/Missing security backport/);
    expect(hash(readFileSync(join(fixture, 'node_modules/braces/lib/parse.js'), 'utf8')))
      .toBe(backports[0].before);
  });

  it('rejects tampered source before changing any dependency file', () => {
    writeFileSync(join(fixture, 'node_modules/braces/lib/compile.js'), '// unexpected bytes');
    expect(() => applyBackports(fixture)).toThrow(/Unexpected source bytes/);
    expect(hash(readFileSync(join(fixture, 'node_modules/braces/lib/parse.js'), 'utf8')))
      .toBe(backports[0].before);
  });

  it('requires a backport review when an upstream version changes', () => {
    writeJson(join(fixture, 'node_modules/braces/package.json'), { name: 'braces', version: '3.0.4' });
    expect(() => applyBackports(fixture)).toThrow(/before changing versions/);
  });

  it('patches nested locked copies as well as hoisted copies', () => {
    const lock = JSON.parse(readFileSync(join(fixture, 'package-lock.json'), 'utf8'));
    writeJson(join(fixture, 'package-lock.json'), {
      packages: { ...lock.packages, ...installCopies('node_modules/consumer/node_modules') },
    });
    expect(applyBackports(fixture)).toEqual({ verified: 8, patched: 8 });
    expect(applyBackports(fixture, { check: true })).toEqual({ verified: 8, patched: 0 });
  });

  it('allows intentionally omitted development dependencies in production installs', () => {
    rmSync(join(fixture, 'node_modules'), { recursive: true, force: true });
    expect(applyBackports(fixture, { omitDev: true })).toEqual({ verified: 0, patched: 0 });
    expect(existsSync(join(fixture, 'node_modules'))).toBe(false);
    expect(() => applyBackports(fixture)).toThrow();
  });

  it('does not skip a missing production dependency or a still-installed vulnerable copy', () => {
    const lock = JSON.parse(readFileSync(join(fixture, 'package-lock.json'), 'utf8'));
    lock.packages['node_modules/braces'].dev = false;
    writeJson(join(fixture, 'package-lock.json'), lock);
    expect(() => applyBackports(fixture, { check: true, omitDev: true }))
      .toThrow(/Missing security backport/);
    rmSync(join(fixture, 'node_modules'), { recursive: true, force: true });
    expect(() => applyBackports(fixture, { omitDev: true })).toThrow();
  });

  it('verifies all real installed copies, including the Netlify consumers', () => {
    expect(applyBackports(root, { check: true })).toEqual({ verified: 4, patched: 0 });
  });
});
