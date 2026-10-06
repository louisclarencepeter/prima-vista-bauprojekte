import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const netlifyRequire = createRequire(require.resolve('netlify-cli/package.json'));
const expressRequire = createRequire(netlifyRequire.resolve('express'));
const configRequire = createRequire(netlifyRequire.resolve('@netlify/config'));
const viteRequire = createRequire(require.resolve('vite'));
const postcssRequire = createRequire(viteRequire.resolve('postcss'));

type ProxyAddress = {
  (request: { socket: { remoteAddress: string }; headers: Record<string, string> },
    trust: (address: string) => boolean): string;
  compile(subnets: string[]): (address: string) => boolean;
};

const proxyAddr = expressRequire('proxy-addr') as ProxyAddress;
const toml = configRequire('smol-toml') as { parse(input: string): Record<string, unknown> };
const { SourceMapConsumer } = postcssRequire('source-map-js') as {
  SourceMapConsumer: new (map: object) => {
    eachMapping(callback: (mapping: object) => void): void;
  };
};

function indexedMap(line: number) {
  return {
    version: 3,
    sections: [{
      offset: { line, column: 0 },
      map: { version: 3, sources: ['renovation.ts'], names: [], mappings: 'AAAA' },
    }],
  };
}

describe('proxy trust used by the Netlify development server', () => {
  it.each(['::ffff:10.0.0.0/8', '::/1'])(
    'does not trust arbitrary IPv4 clients through %s (GHSA-jqcg-44mw-7w3h)',
    (subnet) => {
      const request = {
        socket: { remoteAddress: '198.51.100.2' },
        headers: { 'x-forwarded-for': '203.0.113.4' },
      };
      expect(proxyAddr(request, proxyAddr.compile([subnet]))).toBe('198.51.100.2');
    },
  );

  it.each(['10.0.0.0/8', '::ffff:10.0.0.0/104'])(
    'preserves correctly configured trusted proxies in %s',
    (subnet) => {
      const trust = proxyAddr.compile([subnet]);
      expect(trust('10.1.2.3')).toBe(true);
      expect(trust('198.51.100.2')).toBe(false);
      expect(proxyAddr({
        socket: { remoteAddress: '10.1.2.3' },
        headers: { 'x-forwarded-for': '203.0.113.4' },
      }, trust)).toBe('203.0.113.4');
    },
  );
});

describe('TOML parsing used by Netlify configuration', () => {
  it('preserves the current build, function, and redirect configuration', () => {
    const source = readFileSync(new URL('../../netlify.toml', import.meta.url), 'utf8');
    expect(toml.parse(source)).toMatchObject({
      build: { command: 'npm run build', publish: 'dist', environment: { NODE_VERSION: '22' } },
      functions: { directory: 'netlify/functions', node_bundler: 'esbuild' },
      redirects: expect.any(Array),
    });
  });

  it('rejects duplicate keys', () => {
    expect(() => toml.parse('publish = "dist"\npublish = "other"')).toThrow();
  });

  it('does not rescan the document for each key (GHSA-r4xh-jqrq-34v2)', () => {
    // Instrument the isolated parser to detect quadratic work without timing assertions.
    const script = `
      const { parse } = require(process.argv[1]);
      const source = Array.from({ length: 1000 }, (_, i) => 'k' + i + ' = ' + i).join('\\n');
      const indexOf = String.prototype.indexOf;
      let scannedCharacters = 0;
      let parsed;
      String.prototype.indexOf = function(search, position = 0) {
        if (search === '.') {
          scannedCharacters += Math.max(0, String(this).length - position);
        }
        return indexOf.call(this, search, position);
      };
      try {
        parsed = parse(source);
      } finally {
        String.prototype.indexOf = indexOf;
      }
      process.stdout.write(JSON.stringify({
        keys: Object.keys(parsed).length,
        first: parsed.k0,
        last: parsed.k999,
        scannedCharacters,
        sourceLength: source.length,
      }));
    `;
    const child = spawnSync(process.execPath, [
      '--input-type=commonjs', '-e', script, configRequire.resolve('smol-toml'),
    ], { encoding: 'utf8', timeout: 3000 });

    expect(child.error, child.stderr).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    const result = JSON.parse(child.stdout) as {
      keys: number; first: number; last: number; scannedCharacters: number; sourceLength: number;
    };
    expect(result).toMatchObject({ keys: 1000, first: 0, last: 999 });
    expect(result.scannedCharacters).toBeLessThanOrEqual(result.sourceLength * 4);
  });
});

describe('source-map handling used by Vite and PostCSS', () => {
  it('preserves ordinary indexed source mappings', () => {
    const consumer = new SourceMapConsumer(indexedMap(2));
    const mappings: object[] = [];
    consumer.eachMapping((mapping) => mappings.push(mapping));
    expect(mappings).toEqual([expect.objectContaining({
      source: 'renovation.ts', generatedLine: 3, generatedColumn: 0,
      originalLine: 1, originalColumn: 0,
    })]);
  });

  it.each([-1, 0.5, 10000001])(
    'rejects unsafe section line offset %s (GHSA-68fv-2mgg-jv7q)',
    (line) => {
      expect(() => new SourceMapConsumer(indexedMap(line))).toThrow(/section offset/i);
    },
  );
});
