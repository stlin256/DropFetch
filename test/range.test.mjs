import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contentDisposition, streamDownload } from '../src/http.mjs';

const CONTENT = Buffer.from('0123456789');

function sendRequest(port, { method = 'GET', range } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Connection: 'close' };
    if (range !== undefined) headers.Range = range;
    const outgoing = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/download',
      method,
      headers,
      agent: false,
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
      response.on('error', reject);
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

async function withDownloadServer(content, run, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dropfetch-range-'));
  const filePath = join(directory, 'payload.bin');
  writeFileSync(filePath, content);
  const server = createServer((request, response) => {
    streamDownload(response, request, filePath, 'payload.bin', content.length, options);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await run({ port });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  }
}

test('GET without Range returns 200 with the complete file and download headers', async () => {
  await withDownloadServer(CONTENT, async ({ port }) => {
    const response = await sendRequest(port);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, CONTENT);
    assert.equal(response.headers['content-type'], 'application/octet-stream');
    assert.equal(response.headers['content-length'], String(CONTENT.length));
    assert.equal(response.headers['content-disposition'], contentDisposition('payload.bin'));
    assert.equal(response.headers['accept-ranges'], 'bytes');
    assert.equal(response.headers['content-range'], undefined);
  });
});

test('GET byte ranges return 206 with the requested slice', async () => {
  await withDownloadServer(CONTENT, async ({ port }) => {
    const cases = [
      { range: 'bytes=0-4', start: 0, end: 4 },
      { range: 'bytes=5-', start: 5, end: 9 },
      { range: 'bytes=-4', start: 6, end: 9 },
      { range: 'bytes=5-999', start: 5, end: 9 },
    ];
    for (const { range, start, end } of cases) {
      const response = await sendRequest(port, { range });
      assert.equal(response.status, 206, range);
      assert.deepEqual(response.body, CONTENT.subarray(start, end + 1), range);
      assert.equal(response.headers['content-range'], `bytes ${start}-${end}/${CONTENT.length}`, range);
      assert.equal(response.headers['content-length'], String(end - start + 1), range);
      assert.equal(response.headers['accept-ranges'], 'bytes', range);
      assert.equal(response.headers['content-type'], 'application/octet-stream', range);
      assert.equal(response.headers['content-disposition'], contentDisposition('payload.bin'), range);
    }
  });
});

test('HEAD returns headers and no body for full and ranged requests', async () => {
  await withDownloadServer(CONTENT, async ({ port }) => {
    const full = await sendRequest(port, { method: 'HEAD' });
    assert.equal(full.status, 200);
    assert.equal(full.body.length, 0);
    assert.equal(full.headers['content-length'], String(CONTENT.length));
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.equal(full.headers['content-range'], undefined);

    const ranged = await sendRequest(port, { method: 'HEAD', range: 'bytes=0-4' });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.body.length, 0);
    assert.equal(ranged.headers['content-range'], `bytes 0-4/${CONTENT.length}`);
    assert.equal(ranged.headers['content-length'], '5');
    assert.equal(ranged.headers['accept-ranges'], 'bytes');
  });
});

test('unsatisfiable ranges return 416 without sending file data', async () => {
  await withDownloadServer(CONTENT, async ({ port }) => {
    for (const range of ['bytes=10-', 'bytes=10-12', 'bytes=5-3', 'bytes=-0']) {
      const response = await sendRequest(port, { range });
      assert.equal(response.status, 416, range);
      assert.equal(response.body.length, 0, range);
      assert.equal(response.headers['content-range'], `bytes */${CONTENT.length}`, range);
      assert.equal(response.headers['content-length'], '0', range);
      assert.equal(response.headers['accept-ranges'], 'bytes', range);
    }

    const head = await sendRequest(port, { method: 'HEAD', range: 'bytes=10-' });
    assert.equal(head.status, 416);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers['content-range'], `bytes */${CONTENT.length}`);
    assert.equal(head.headers['content-length'], '0');
    assert.equal(head.headers['accept-ranges'], 'bytes');
  });
});

test('multi-range and malformed Range headers fall back to the full 200 response', async () => {
  await withDownloadServer(CONTENT, async ({ port }) => {
    const ranges = ['bytes=0-4,6-9', 'bytes=0-4,', 'bytes=abc', 'bytes=', 'bytes=-', 'items=0-4', 'bytes=0-4x'];
    for (const range of ranges) {
      const response = await sendRequest(port, { range });
      assert.equal(response.status, 200, range);
      assert.deepEqual(response.body, CONTENT, range);
      assert.equal(response.headers['content-length'], String(CONTENT.length), range);
      assert.equal(response.headers['accept-ranges'], 'bytes', range);
      assert.equal(response.headers['content-range'], undefined, range);
    }
  });
});

test('zero-byte files serve 200 with no content and 416 for any range', async () => {
  await withDownloadServer(Buffer.alloc(0), async ({ port }) => {
    const full = await sendRequest(port);
    assert.equal(full.status, 200);
    assert.equal(full.body.length, 0);
    assert.equal(full.headers['content-length'], '0');
    assert.equal(full.headers['accept-ranges'], 'bytes');

    const head = await sendRequest(port, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers['content-length'], '0');

    for (const range of ['bytes=0-', 'bytes=0-0', 'bytes=-1']) {
      const response = await sendRequest(port, { range });
      assert.equal(response.status, 416, range);
      assert.equal(response.body.length, 0, range);
      assert.equal(response.headers['content-range'], 'bytes */0', range);
      assert.equal(response.headers['content-length'], '0', range);
      assert.equal(response.headers['accept-ranges'], 'bytes', range);
    }
  });
});

test('ranged downloads still pass chunks through the throttle', async () => {
  let waits = 0;
  const throttle = {
    async wait() {
      waits += 1;
    },
  };
  await withDownloadServer(CONTENT, async ({ port }) => {
    const response = await sendRequest(port, { range: 'bytes=-4' });
    assert.equal(response.status, 206);
    assert.deepEqual(response.body, CONTENT.subarray(6));
    assert.ok(waits > 0);
  }, { throttle });
});
