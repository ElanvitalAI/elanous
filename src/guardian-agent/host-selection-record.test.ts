import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostDispatchLedgerPath } from '../kit/resource-facts/host-spread.js';
import { guardianLive, routePath } from './live.js';

test('Guardian live route records the selected host and refuses an unrecorded route', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-route-record-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const live = guardianLive(new Date(), [], { later: true, procs: () => null, registry: () => [] });
    try {
      const at = new Date().toISOString();
      live.ports.writeRoute({ host: 'old', why: 'test', ranked: [], at });
      const rows = readFileSync(hostDispatchLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ host: 'old', purpose: 'guardian-route', at: Date.parse(at) });
      expect(JSON.parse(readFileSync(routePath(root), 'utf8')).host).toBe('old');
      rmSync(hostDispatchLedgerPath(root));
      mkdirSync(hostDispatchLedgerPath(root));
      expect(() => live.ports.writeRoute({ host: 'other', why: 'test', ranked: [], at })).toThrow('host selection could not be recorded');
      expect(JSON.parse(readFileSync(routePath(root), 'utf8')).host).toBe('old');
    } finally { live.close(); }
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
