import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTscRadiusPolicy, withTscSlot } from '../../src/kit/tsc-radius/live.js';
import type { SlotEntry, SlotPorts } from '../../src/kit/tsc-radius/slot-ledger.js';
import { ensureDts } from './tsc-dts-cache.js';

test('ensureDts uses the optional 30s slot budget; required callers still wait 600s', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'dts-slot-'));
  try {
    const tree = join(scratch, 'tree'); mkdirSync(tree);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
    const main = git('rev-parse', 'HEAD');
    mkdirSync(join(tree, 'node_modules'));
    const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'cache');
    expect([policy.slots.optionalWaitSec, policy.slots.waitSec]).toEqual([30, 600]);
    const entries: SlotEntry[] = [{ id: 'busy', pid: 1, kind: 'gate-full', gb: 40, startedAt: 0, owner: 'busy' }];
    let now = 0; let locked = false; const logs: string[] = []; const messages: string[] = [];
    const ports: SlotPorts = {
      now: () => now, alive: () => true, memory: () => ({ totalGb: 64, availableGb: 30 }),
      lock: () => locked ? false : (locked = true), unlock: () => { locked = false; },
      read: () => [...entries], write: () => { throw new Error('must not acquire a slot'); },
      sleep: ms => { now += ms; }, log: line => logs.push(line),
    };
    const result = ensureDts(main, tree, tree, { compiler: { name: 'tsgo', version: 'test' }, script: join(scratch, 'must-not-run') }, policy, line => messages.push(line), { ports });
    expect(result).toBeNull();
    expect(now).toBe(30_000);
    expect(logs.some(line => line.includes('owner=dts-emit:') && line.includes('waited=30s'))).toBe(true);
    expect(messages.some(line => line.includes('emit-refused no-free-slot'))).toBe(true);
    expect(messages.some(line => line.includes('whole-source affected program'))).toBe(true);
    expect(existsSync(join(policy.dts.dir, `${main}.ok`))).toBe(false);
    expect(readdirSync(policy.dts.dir)).toEqual([]);

    // A non-default value proves ensureDts forwards its policy rather than reloading it.
    now = 0;
    policy.slots.optionalWaitSec = 2;
    policy.slots.pollSec = 1; // The queue checks its deadline at poll intervals.
    expect(ensureDts(main, tree, tree, { compiler: { name: 'tsgo', version: 'test' }, script: join(scratch, 'must-not-run') }, policy, () => {}, { ports })).toBeNull();
    expect(now).toBe(2_000);

    now = 0;
    const required = withTscSlot('land-full', 'required-control', () => { throw new Error('must not run'); }, () => {}, 'tsgo', 'required', { policy, ports });
    expect(required).toHaveProperty('refused');
    expect(now).toBe(600_000);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
