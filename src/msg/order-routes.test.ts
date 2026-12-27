import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { loadOrderRoutes, sendOrder, type OrderDoor } from './order-routes.js';

const repo = join(import.meta.dir, '../..');
const ORDER = ['msg', 'post', '--from', 'OP', '--to', 'GUARDIAN', '--kind', 'request', '--body', 'the HQ is overloaded and no cause was observed'];

/** The scene's own board took any cell. The real one refused every one of them (no path, no proof), and the order was gone. */
test('the real release board takes the cell an order opens · the same cell without a path and a proof is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'order-cell-'));
  try {
    const outs: string[] = [];
    const door = (strip: boolean): OrderDoor => argv => {
      if (argv[0] === 'msg') return { rc: 2, out: 'msg: no-act-door: GUARDIAN has none' };
      const args = strip ? argv.filter((a, i) => a !== '--ref' && argv[i - 1] !== '--ref' && !a.startsWith('--proof-') && !argv[i - 1]?.startsWith('--proof-')).map(a => a.replace(/\n대상 경로: .*$/u, '')) : argv;
      const r = spawnElanousSync([`--test=${root}`, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ELANOUS_TRACK: 'OP' } });
      outs.push(`${r.stdout}${r.stderr}`);
      return { rc: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const cell = loadOrderRoutes().symptoms.unobserved!.cell!;
    expect(sendOrder(door(true), ORDER, 'unobserved', { version: '9.9.9' }).rc).toBe(1);
    expect(outs[0]).toContain('done-proof-required');
    expect(sendOrder(door(false), ORDER, 'unobserved', { version: '9.9.9' })).toMatchObject({ rc: 0, routed: { cell } });
    // the next order for it is the same outcome, not a failure
    expect(sendOrder(door(false), ORDER, 'unobserved', { version: '9.9.9' }).rc).toBe(0);
    expect(outs[2]).toContain('이미 있는 칸');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
