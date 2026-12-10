import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const blobsRequire = createRequire(require.resolve('@netlify/blobs'));
const devUtilsRequire = createRequire(blobsRequire.resolve('@netlify/dev-utils'));
const serverRequire = createRequire(devUtilsRequire.resolve('@whatwg-node/server'));
const fetchRequire = createRequire(serverRequire.resolve('@whatwg-node/fetch'));
const nodeFetchPath = fetchRequire.resolve('@whatwg-node/node-fetch');

// Isolate parsing so a vulnerable dependency cannot hang or crash the test runner.
const parseInChild = `
  const { Request } = require(process.argv[1]);
  const { boundary, body } = JSON.parse(process.argv[2]);
  (async () => {
    const request = new Request('http://localhost/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
      body: Buffer.from(body, 'latin1'),
    });
    const form = await request.formData();
    const result = [];
    for (const [name, value] of form) {
      result.push(typeof value === 'string' ? { name, value } : {
        name,
        filename: value.name,
        type: value.type,
        bytes: Array.from(new Uint8Array(await value.arrayBuffer())),
      });
    }
    process.stdout.write(JSON.stringify(result));
  })().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
`;

function runInChild(script: string, input: { boundary: string; body?: string }) {
  const child = spawnSync(process.execPath, [
    '--input-type=commonjs', '-e', script, nodeFetchPath, JSON.stringify(input),
  ], { encoding: 'utf8', timeout: 3000 });

  expect(child.error, child.stderr).toBeUndefined();
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout);
}

function parseMultipart(boundary: string, body: string) {
  return runInChild(parseInChild, { boundary, body });
}

function textPart(boundary: string, extraHeaders = '') {
  return `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="title"\r\n'
    + extraHeaders
    + '\r\nRenovation photo\r\n'
    + `--${boundary}--\r\n`;
}

describe('multipart parser used by the Netlify Blobs dependency chain', () => {
  it('preserves text fields and binary image files', () => {
    const boundary = 'prima-vista-upload';
    const bytes = [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff];
    const body = `--${boundary}\r\n`
      + 'Content-Disposition: form-data; name="title"\r\n\r\nRenovation photo\r\n'
      + `--${boundary}\r\n`
      + 'Content-Disposition: form-data; name="file"; filename="renovation.png"\r\n'
      + 'Content-Type: image/png\r\n\r\n'
      + Buffer.from(bytes).toString('latin1')
      + `\r\n--${boundary}--\r\n`;

    expect(parseMultipart(boundary, body)).toEqual([
      { name: 'title', value: 'Renovation photo' },
      { name: 'file', filename: 'renovation.png', type: 'image/png', bytes },
    ]);
  });

  it('preserves parsing with a 252-byte boundary', () => {
    const boundary = 'x'.repeat(252);
    expect(parseMultipart(boundary, textPart(boundary))).toEqual([
      { name: 'title', value: 'Renovation photo' },
    ]);
  });

  it('does not hang on a fragmented boundary (GHSA-xjh9-v7x6-24jw)', () => {
    const script = `
      const requireFromFetch = require('node:module').createRequire(process.argv[1]);
      const { Busboy } = requireFromFetch('@fastify/busboy');
      const { boundary } = JSON.parse(process.argv[2]);
      const parser = new Busboy({
        headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
      });
      parser.write(Buffer.from('--' + boundary.slice(0, -1)));
      parser.write(Buffer.from('X'), error => {
        if (error) {
          console.error(error);
          process.exitCode = 1;
        } else {
          process.stdout.write(JSON.stringify({ completed: true }));
        }
        parser.destroy();
      });
    `;
    expect(runInChild(script, { boundary: 'A'.repeat(252) })).toEqual({ completed: true });
  });

  it.each(['__proto__', 'constructor', 'toString'])(
    'handles a %s part header without crashing (GHSA-x8mw-p69m-v3mx)',
    (header) => {
      const boundary = 'prima-vista-header';
      expect(parseMultipart(boundary, textPart(boundary, `${header}: safe-value\r\n`))).toEqual([
        { name: 'title', value: 'Renovation photo' },
      ]);
    },
  );
});
