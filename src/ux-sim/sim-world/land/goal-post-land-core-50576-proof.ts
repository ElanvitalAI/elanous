// A carried order enters through the CEO tick, with only its external door faked.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, ticksPath } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50576-PROOF',
  title: 'A carried order records its actual recipient',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    const mandate = loadMandate();
    const now = Date.parse('2026-12-24T00:00:00Z');
    const path = ticksPath(root, mandate);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ at: new Date(now - 1000).toISOString(), deviations: [], unsent: [{ owner: 'EXAMPLE', cause: 'synthetic-unregistered', argv: ['msg', 'post', '--from', 'OP', '--to', 'EXAMPLE', '--kind', 'request', '--body', 'Please act'], at: new Date(now - 1000).toISOString() }] }) + '\n');
    const sent: string[][] = [];
    const row = await runCeoTick({ root, mandate, nowMs: now, version: '9.9.9', ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }) }, door: argv => { sent.push([...argv]); return { rc: 0, out: 'posted #1' }; } });
    assert.equal(sent.some(a => a[0] === 'msg' && a.includes('EXAMPLE')), true);
    const directRouted = row.routed?.some(r => r.symptom === 'synthetic-unregistered' && r.named === 'EXAMPLE' && r.to === 'EXAMPLE');
    // The next tick routes a carried order to a cell and persists both the retry result and destination.
    const retryRoot = join(ctx.universeRoot, 'retry');
    const retryPath = ticksPath(retryRoot, mandate);
    mkdirSync(dirname(retryPath), { recursive: true });
    const order = ['msg', 'post', '--from', 'OP', '--to', 'EXAMPLE', '--kind', 'request', '--body', 'Please act'];
    // Seed only the prior unsent input; the checked retry row is written by runCeoTick.
    writeFileSync(retryPath, JSON.stringify({ at: new Date(now - 1000).toISOString(), deviations: [], unsent: [{ owner: 'EXAMPLE', cause: 'synthetic-retry', argv: order, at: new Date(now - 1000).toISOString() }] }) + '\n');
    const calls: string[][] = [];
    const retry = await runCeoTick({ root: retryRoot, mandate, nowMs: now, version: '9.9.9', ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }) }, door: argv => {
      calls.push([...argv]);
      if (argv[0] === 'msg') return { rc: 2, out: 'msg: no-act-door: EXAMPLE has none' };
      return { rc: 0, out: 'added' };
    } });
    assert.deepEqual(calls.slice(0, 2).map(a => a.slice(0, 3)), [['msg', 'post', '--from'], ['release', 'checklist', 'add']]);
    assert.equal(calls[1]?.[3], 'NO-DOOR-EXAMPLE-SYNTHETIC-RETRY');
    assert.equal(calls[1]?.[calls[1]!.indexOf('--version') + 1], '9.9.9');
    assert.deepEqual(retry.resent, [{ owner: 'EXAMPLE', cause: 'synthetic-retry', rc: 0 }]);
    assert.deepEqual(retry.routed?.find(r => r.symptom === 'synthetic-retry'), { symptom: 'synthetic-retry', named: 'EXAMPLE', cell: 'NO-DOOR-EXAMPLE-SYNTHETIC-RETRY' });
    const saved = JSON.parse(readFileSync(retryPath, 'utf8').trim().split('\n').at(-1)!);
    assert.deepEqual(saved.resent, [{ owner: 'EXAMPLE', cause: 'synthetic-retry', rc: 0 }]);
    assert.deepEqual(saved.routed?.find((r: { symptom: string }) => r.symptom === 'synthetic-retry'), { symptom: 'synthetic-retry', named: 'EXAMPLE', cell: 'NO-DOOR-EXAMPLE-SYNTHETIC-RETRY' });
    assert.equal(directRouted, true, 'successful unregistered order records its actual recipient');
    return { ok: true };
  },
}];
