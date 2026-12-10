import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const netlifyRequire = createRequire(require.resolve('netlify-cli/package.json'));
const micromatchRequire = createRequire(netlifyRequire.resolve('micromatch'));
const imagesRequire = createRequire(netlifyRequire.resolve('@netlify/images'));
const ipxRequire = createRequire(imagesRequire.resolve('ipx'));

type Ast = { type: string; value?: string; nodes?: Ast[] };
const braces = micromatchRequire('braces') as {
  (input: string): string[];
  parse(input: string): Ast;
  compile(input: string | Ast): string;
  expand(input: string | Ast): string[];
  stringify(input: string | Ast): string;
};
const micromatch = netlifyRequire('micromatch') as {
  (paths: string[], pattern: string): string[];
};

describe('bounded brace parsing in Netlify tooling (GHSA-vfj7-8cjw-p6xm)', () => {
  it.each(['parse', 'compile', 'expand', 'stringify'] as const)(
    'rejects excessive brace nesting before %s exhausts the call stack',
    (method) => {
      const pattern = '{'.repeat(4000) + 'x' + '}'.repeat(4000);
      expect(() => braces[method](pattern)).toThrow(/nesting depth exceeds 100/);
    },
  );

  it('bounds parentheses as well as curly braces', () => {
    const pattern = '('.repeat(4000) + 'x' + ')'.repeat(4000);
    expect(() => braces.compile(pattern)).toThrow(/nesting depth exceeds 100/);
  });

  it.each(['compile', 'expand', 'stringify'] as const)(
    'bounds manually supplied ASTs in %s',
    (method) => {
      let node: Ast = { type: 'text', value: 'x' };
      for (let depth = 0; depth < 150; depth++) {
        node = { type: 'brace', nodes: [node] };
      }
      expect(() => braces[method]({ type: 'root', nodes: [node] }))
        .toThrow(/nesting depth exceeds 100/);
    },
  );

  it.each(['compile', 'expand', 'stringify'] as const)(
    'rejects cyclic ASTs in %s without stack exhaustion',
    (method) => {
      const node: Ast = { type: 'root', nodes: [] };
      node.nodes!.push(node);
      expect(() => braces[method](node)).toThrow(/nesting depth exceeds 100/);
    },
  );

  it('preserves the default compilation, nested alternatives, and ranges', () => {
    expect(braces('netlify/{functions,edge-functions}/*.{ts,js}'))
      .toEqual(['netlify/(functions|edge-functions)/*.(ts|js)']);
    expect(braces.expand('file-{a,{b,c}}-{01..03}'))
      .toEqual(['file-a-01', 'file-a-02', 'file-a-03',
        'file-b-01', 'file-b-02', 'file-b-03', 'file-c-01', 'file-c-02', 'file-c-03']);
    expect(micromatch(['netlify/functions/contact.ts', 'netlify/functions/auth.js', 'src/App.tsx'],
      'netlify/{functions,edge-functions}/*.{ts,js}'))
      .toEqual(['netlify/functions/contact.ts', 'netlify/functions/auth.js']);
  });

  it('preserves the maximum allowed nesting and literal delimiters', () => {
    const pattern = '{'.repeat(100) + 'x' + '}'.repeat(100);
    expect(braces.stringify(pattern)).toBe(pattern);
    expect(braces.expand(pattern)).toEqual([pattern]);
    expect(braces.compile(pattern)).toBe(pattern);
    for (const literal of ['\\{'.repeat(150), '[' + '{'.repeat(150) + ']',
      '"' + '{'.repeat(150) + '"']) {
      expect(() => braces.compile(literal)).not.toThrow();
    }
  });
});

describe('Netlify image development integration', () => {
  it('retains IPX image resizing, remote-image protection, and method validation', () => {
    const script = `
      const http = require('node:http');
      const sharp = require(process.argv[2]);
      (async () => {
        const { ImageHandler } = await import(process.argv[1]);
        const image = await sharp({ create: { width: 4, height: 2, channels: 3,
          background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
        const server = http.createServer((request, response) => {
          response.writeHead(200, { 'content-type': 'image/png' });
          response.end(image);
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
          const origin = 'http://127.0.0.1:' + server.address().port;
          const handler = new ImageHandler({ logger: { warn() {} }, imagesConfig: {} });
          const request = new Request(origin + '/.netlify/images?url=/image.png&w=2&fm=png');
          const response = await handler.match(request).handle(origin);
          const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
          const forbidden = await handler.match(new Request(origin +
            '/.netlify/images?url=https://example.invalid/image.png')).handle(origin);
          const post = await handler.match(new Request(request.url, { method: 'POST' })).handle(origin);
          process.stdout.write(JSON.stringify({ status: response.status, width: metadata.width,
            height: metadata.height, format: metadata.format, forbidden: forbidden.status, post: post.status }));
        } finally {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `;
    const child = spawnSync(process.execPath, [
      '--input-type=commonjs', '-e', script,
      netlifyRequire.resolve('@netlify/images'), ipxRequire.resolve('sharp'),
    ], { encoding: 'utf8', timeout: 5000 });
    expect(child.error, child.stderr).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({
      status: 200, width: 2, height: 1, format: 'png', forbidden: 403, post: 405,
    });
  });
});

describe('Netlify development dependency security', () => {
  it('does not lock a vulnerable node-forge version (GHSA-86w9-cpqp-85rv)', () => {
    const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
    const versions = Object.entries(lock.packages)
      .filter(([path]) => path === 'node_modules/node-forge' || path.endsWith('/node_modules/node-forge'))
      .map(([, metadata]) => (metadata as { version: string }).version);
    const vulnerable = versions.filter((version) => {
      const [major, minor, patch] = version.split('.').map(Number);
      return major < 1 || (major === 1 && (minor < 4 || (minor === 4 && patch <= 0)));
    });
    expect(vulnerable).toEqual([]);
  });
});
