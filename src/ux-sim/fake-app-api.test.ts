import { afterEach, describe, expect, test } from 'bun:test';
import {
  buildFakeAppApiHar,
  createFakeAppApiSimulator,
  exchangesFromHarArchive,
  exchangesFromRecordedRequests,
  redactApiHeaders,
  type FakeAppApiSimulator,
} from './fake-app-api.js';
import type { RecordedRequest } from '../webclone/network-record.js';

let activeSim: FakeAppApiSimulator | null = null;

afterEach(() => {
  if (activeSim) {
    activeSim.restore();
    activeSim = null;
  }
});

describe('APP-API-MOCK-RECORD (fake-app-api HAR simulator)', () => {
  test('redacts sensitive headers and converts RecordedRequest entries to HAR 1.2 and back', () => {
    const clean = redactApiHeaders({
      Authorization: 'Bearer secret-token',
      Cookie: 'sid=top-secret',
      'X-API-Key': 'api-key-val',
      'Content-Type': 'application/json',
    });
    expect(clean).toEqual({
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'content-type': 'application/json',
    });

    const records: RecordedRequest[] = [
      {
        requestId: 'req-1',
        url: 'https://api.example.test/v1/items',
        method: 'GET',
        resourceType: 'Fetch',
        requestHeaders: { Authorization: 'Bearer super-secret' },
        postData: null,
        startedAt: 1_000,
        status: 200,
        statusText: 'OK',
        responseHeaders: { 'content-type': 'application/json', 'set-cookie': 'session=abc' },
        mimeType: 'application/json',
        encodedDataLength: 24,
        endedAt: 1_020,
        outcome: 'finished',
        failureReason: null,
        body: JSON.stringify({ items: ['a', 'b'] }),
        step: { index: 1, label: 'list-items' },
      },
      {
        requestId: 'req-2',
        url: 'https://api.example.test/v1/pending',
        method: 'GET',
        resourceType: 'Fetch',
        requestHeaders: {},
        postData: null,
        startedAt: 1_030,
        status: null,
        statusText: '',
        responseHeaders: {},
        mimeType: null,
        encodedDataLength: null,
        endedAt: null,
        outcome: 'pending',
        failureReason: null,
        body: null,
        step: null,
      },
    ];

    const exchanges = exchangesFromRecordedRequests(records);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].requestHeaders?.authorization).toBe('[REDACTED]');
    expect(exchanges[0].responseHeaders?.['set-cookie']).toBe('[REDACTED]');

    const har = buildFakeAppApiHar(exchanges, () => new Date(1_760_000_000_000));
    expect(har.log.version).toBe('1.2');
    expect(har.log.entries).toHaveLength(1);
    expect(JSON.stringify(har)).not.toContain('super-secret');
    expect(JSON.stringify(har)).not.toContain('session=abc');

    const roundTripped = exchangesFromHarArchive(har);
    expect(roundTripped).toHaveLength(1);
    expect(roundTripped[0].responseBody).toBe(JSON.stringify({ items: ['a', 'b'] }));
  });

  test('replays sequential responses offline via fake-fetch and records redacted HAR transcript', async () => {
    const har = buildFakeAppApiHar([
      {
        method: 'POST',
        url: 'https://api.example.test/v1/orders',
        status: 201,
        responseBody: JSON.stringify({ orderId: 'ord-1', seq: 1 }),
      },
      {
        method: 'POST',
        url: 'https://api.example.test/v1/orders',
        status: 201,
        responseBody: JSON.stringify({ orderId: 'ord-2', seq: 2 }),
      },
    ]);

    activeSim = createFakeAppApiSimulator(har);

    const first = await fetch('https://api.example.test/v1/orders', {
      method: 'POST',
      headers: { authorization: 'Bearer raw-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ sku: 'coffee' }),
    });
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ orderId: 'ord-1', seq: 1 });

    const second = await fetch('https://api.example.test/v1/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sku: 'tea' }),
    });
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual({ orderId: 'ord-2', seq: 2 });

    const recordedHar = activeSim.toHar();
    expect(recordedHar.log.entries).toHaveLength(2);
    expect(JSON.stringify(recordedHar)).not.toContain('raw-secret');
    expect(activeSim.recordedExchanges()[0].requestHeaders?.authorization).toBe('[REDACTED]');
  });
});
