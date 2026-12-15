/**
 * A stand-in OTLP/HTTP collector, run in Node by Vitest's global setup.
 *
 * The Worker under test exports to it over a real `fetch`, which is the point:
 * the OTLP exporters resolve to their non-Node build under workerd, and only a
 * real request proves that build works there.
 *
 * Besides receiving OTLP it answers to three control paths for the tests:
 *   GET  /_received  every body received so far, in order
 *   POST /_hold      hold every later export open until /_release
 *   POST /_release   answer the held exports; stop holding
 */
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { TestProject } from 'vitest/node';

export interface Received {
  path: string;
  body: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    collectorUrl: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const received: Received[] = [];
  let holding = false;
  const held: ServerResponse[] = [];

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const path = request.url ?? '';
      if (path === '/_received') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(received));
        return;
      }
      if (path === '/_hold') {
        holding = true;
        response.writeHead(204).end();
        return;
      }
      if (path === '/_release') {
        holding = false;
        for (const pending of held.splice(0)) pending.writeHead(200).end('{}');
        response.writeHead(204).end();
        return;
      }
      if (path === '/_reset') {
        received.length = 0;
        response.writeHead(204).end();
        return;
      }
      received.push({ path, body });
      if (holding) {
        held.push(response);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  project.provide('collectorUrl', `http://127.0.0.1:${port}`);

  return () =>
    new Promise<void>((resolve) => {
      for (const pending of held.splice(0)) pending.destroy();
      server.close(() => resolve());
    });
}
