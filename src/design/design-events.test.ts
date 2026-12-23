import { expect, test } from 'bun:test';
import { corsPreflight } from '../nexus/api/json-response.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore, logsDbPath } from '../mss/logging/log-store.js';
import { designEventKey, recordDesignEvent } from './design-events.js';

test('durable operation receipt and safe refusal in design logs', () => {
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = mkdtempSync(join(tmpdir(), 'design-events-'));
  try {
    const event = { operationId: 'retry-1', action: 'edit', outcome: 'refused', reason: 'secret payload!' } as const;
    expect(designEventKey(event)).toBe('design:3998fbdb8d844aa01d03de09b39b7b082e03bee469c40387bf2fedb81b1883f8');
    recordDesignEvent(event);
    recordDesignEvent(event);
    const store = LogStore.openReadOnly(logsDbPath());
    try {
      const rows = store.query({ surfaces: ['design'] });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.event).toBe('design.edit');
      expect(JSON.parse(String(rows[0]!.data))).toEqual({ action: 'edit', outcome: 'refused', reason: 'other' });
    } finally { store.close(); }
  } finally { if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous; }
});

test('a page on another address may send the action headers', () => {
  const allowed = corsPreflight().headers.get('access-control-allow-headers') ?? '';
  for (const name of ['x-design-operation-id', 'x-design-home']) expect(allowed).toContain(name);
});
