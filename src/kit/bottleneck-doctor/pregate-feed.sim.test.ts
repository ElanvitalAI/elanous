import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, draft } from './index.js';
import { cycle, doctorHome } from './cycle.js';
import { loadDoctor, observe } from './live.js';
import { meterOnce, stageMeterLogPath } from '../stage-meter/node.js';
import { loadCouncil } from '../pipeline-council/node.js';
import { evalSignal, foldTable, frontRed } from '../pipeline-council/index.js';

const config = loadDoctor();
const at = Date.parse('2026-12-28T08:00:00Z');
const ports = { prescribe() {}, settle() {}, notice() {} };

test.each(['unreadable', 'empty', 'measured'] as const)('gate-desk pregate feed: %s', async mode => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-pregate-feed-'));
  try {
    const desk = join(root, 'gate-desk');
    mkdirSync(desk, { recursive: true });
    const path = join(desk, 'events.jsonl');
    if (mode === 'unreadable') mkdirSync(path);
    else {
      const rows = mode === 'empty' ? [] : Array.from({ length: 5 }, (_, i) => ({
        at: new Date(at - i * 1000).toISOString(), kind: 'pregate-light', key: `test-${i}`, ev: 'done', rc: i < 3 ? 1 : 0,
      }));
      writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''));
    }
    const facts = await observe(root, at, config, {
      world: () => ({ ok: true, at: new Date(at).toISOString(), rows: [] }), hqLoad: () => 1.6,
      refusals: () => [{ cls: 'infra' }], idle: async () => null, jobKindZeroSuccess: async () => [],
      gitLog: () => ({ status: 0, stdout: '' }), followUps: false, env: {},
    });
    const selection = decide(facts, config.policy, config.risk, config.targets, config.owners);
    const candidate = selection.candidates[0];
    expect(candidate).toMatchObject({ cause_key: 'hq-overload-infra', owner: 'GUARDIAN' });
    cycle(root, facts, candidate, draft(candidate, at, config.policy), config.policy, ports, selection.nonBinding);
    const row = JSON.parse(readFileSync(join(doctorHome(root), 'observations.jsonl'), 'utf8'));
    expect(row.cause).toBe('hq-overload-infra');
    if (mode === 'unreadable') expect(row.probes.pregate_failure_rate).toMatchObject({ ok: false, error: expect.stringContaining('EISDIR') });
    if (mode === 'empty') expect(row.probes.pregate_failure_rate).toMatchObject({ ok: false, absence: 'no completed pregate signals' });
    if (mode === 'measured') expect(row.metrics.pregate_failure_rate).toBeCloseTo(0.6);
    const meter = await meterOnce(root, at, { observe: async () => facts });
    expect(JSON.parse(readFileSync(stageMeterLogPath(root), 'utf8')).probes.pregate_failure_rate).toEqual(row.probes.pregate_failure_rate);
    const council = loadCouncil();
    const verdicts = council.policy.signals.map(signal => evalSignal(signal, { doctor: { ok: true, value: meter } }, at));
    expect(frontRed(foldTable(council.policy, verdicts, council.owners))).toMatchObject({ red: ['hq-overload-infra'], owner: 'GUARDIAN' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
