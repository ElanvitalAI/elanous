import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerLandCommands } from '../../../cli/land-graph-cli.js';
import { registerPulseCommands } from '../../../loops/op-pulse-cli.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { _setCliBinSearchForTesting } from '../../../storage/cli-bin.js';
import * as federation from '../../../els/federation-client.js';

test.each([
  { scene: 'threshold', count: 20 },
  { scene: 'below threshold', count: 19 },
  { scene: 'read failure', count: 20 },
  { scene: 'empty', count: 0 },
  { scene: 'large', count: 152 },
])('throughput conflict backlog: $scene', async ({ scene, count }) => {
  const root = mkdtempSync(join(tmpdir(), 'throughput-conflicts-'));
  const now = new Date().toISOString();
  const head = 'a'.repeat(40);
  const prs: PrInfo[] = Array.from({ length: count + 3 }, (_, i) => ({
    number: i + 1, head, base: 'main', title: 'Fixture', author: 'fixture',
    state: 'OPEN', labels: [], draft: false, files: [], updatedAt: now,
  }));
  const oldEnv = {
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE,
    ELANOUS_REPO: process.env.ELANOUS_REPO,
    PATH: process.env.PATH,
  };
  const oldExit = process.exitCode;
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const err = spyOn(console, 'error').mockImplementation(() => {});
  const panes = spyOn(federation, 'federationPanesForPool').mockResolvedValue([]);
  try {
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_SEAT_STATE = join(root, 'seat-state');
    process.env.ELANOUS_REPO = resolve(import.meta.dir, '../../../..');
    writeFileSync(join(root, 'config.json'), '{}');
    const land = join(root, 'land-graph');
    mkdirSync(land);
    writeFileSync(join(land, 'last-tick.json'), JSON.stringify({ at: now, mode: 'live', ready: 0, readyNotLanded: 0 }));
    const entry = { at: now, mode: 'live', event: 'decision', action: 'skip', cls: 'merge-conflict' } as const;
    if (scene === 'read failure') {
      mkdirSync(join(land, 'ledger.jsonl'));
    } else {
      for (const { number } of prs.slice(0, count)) appendLedger(root, { ...entry, pr: number, head });
      if (count) {
        appendLedger(root, { ...entry, pr: 1, head }); // duplicate
        if (scene === 'large') appendLedger(root, { ...entry, pr: count + 1, head: 'b'.repeat(40) }); // previous head
        appendLedger(root, { ...entry, pr: count + 2, head });
        appendLedger(root, { ...entry, pr: count + 2, head, event: 'landed' }); // superseded
        appendLedger(root, { ...entry, pr: count + 3, head, synthetic: true });
      }
    }
    const gh = join(root, 'gh');
    const rows = prs.map(({ number, updatedAt }) => ({ number, headRefOid: head, files: [], isDraft: false, updatedAt }));
    writeFileSync(gh, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(rows)}\nJSON\n`, { mode: 0o700 });
    _setCliBinSearchForTesting(() => [gh]);
    process.env.PATH = `${root}:${oldEnv.PATH ?? ''}`;
    const program = new Command();
    registerLandCommands(program, () => ({
      stateRoot: root, mode: 'live', slots: 1, now: () => new Date(now),
      listPrs: async () => prs, prNow: async () => null, receipt: () => null,
      olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    }));
    registerPulseCommands(program);
    process.exitCode = 0;
    await program.parseAsync(['land', 'graph', 'status'], { from: 'user' });
    const status = log.mock.calls.map(([line]) => String(line)).join('\n');
    const statusError = err.mock.calls.map(([line]) => String(line)).join('\n');
    const statusCode = process.exitCode;
    process.exitCode = 0;
    log.mockClear();
    await program.parseAsync(['pulse', 'throughput'], { from: 'user' });
    const throughput = log.mock.calls.map(([line]) => String(line)).join('\n');
    const first = throughput.split('\n')[0]!;
    const skipCount = status.match(/skip merge-conflict/g)?.length ?? 0;
    process.stdout.write(`[${scene}] land graph status exit=${statusCode}, skip merge-conflict=${skipCount}\n${status.split('\n')[0] || statusError}\npulse throughput exit=${process.exitCode}\n${first}\n`);
    expect(process.exitCode).toBe(0);
    if (scene === 'read failure') {
      expect(statusCode).toBe(1);
      expect(statusError).toContain('land:');
      expect(throughput).toContain('land ledger(read failed)');
    } else {
      expect(statusCode).toBe(0);
      expect(status.split('\n')[0]).toContain('ready 0');
      expect(skipCount).toBe(count + (scene === 'large' ? 1 : 0)); // status also shows the previous head
    }
    if (count >= 20 && scene !== 'read failure') {
      expect(first).toContain('conflict-backlog → L-REPAIR (TC)');
    } else {
      expect(first).not.toContain('conflict-backlog');
    }
  } finally {
    _setCliBinSearchForTesting(null);
    panes.mockRestore();
    err.mockRestore();
    log.mockRestore();
    process.exitCode = oldExit ?? 0;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
