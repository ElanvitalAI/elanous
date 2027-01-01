import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

test.each(['hq_load', 'refusals', 'empty', 'healthy'] as const)('a %s observation keeps the land diagnosis and records its evidence', async mode => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-hq-observation-'));
  try {
    const world = () => ({ ok: true as const, at: new Date(at).toISOString(), rows: mode === 'empty' ? [] : [{ kind: 'host', id: 'worker', status: 'ready', facts: { ratio: 0.5 } }] });
    const hqLoad = () => { if (mode === 'hq_load') throw new Error('injected HQ read failure'); return mode === 'empty' ? null : 1.6; };
    const refusals = () => { if (mode === 'refusals') throw new Error('injected pregate read failure'); return mode === 'empty' ? [] : [{ cls: 'infra' }]; };
    const facts = await observe(root, at, config, { world, refusals, hqLoad, idle: async () => null,
      jobKindZeroSuccess: async () => [], gitLog: () => ({ status: 0, stdout: '' }), followUps: false, env: {} });
    const selection = decide(facts, config.policy, config.risk, config.targets, config.owners);
    const candidate = selection.candidates[0];
    expect(candidate).toBeDefined();
    const report = cycle(root, facts, candidate, draft(candidate, at, config.policy), config.policy, ports, selection.nonBinding);
    const row = JSON.parse(readFileSync(join(doctorHome(root), 'observations.jsonl'), 'utf8'));
    expect(row.cause).toBe(report.cause);
    expect(row.cause).not.toBeNull();
    const meter = await meterOnce(root, at, { observe: async () => facts });
    const saved = JSON.parse(readFileSync(stageMeterLogPath(root), 'utf8'));
    expect(saved.probes).toEqual(meter.probes);
    const council = loadCouncil();
    const readings = { doctor: { ok: true, value: meter } };
    const verdicts = council.policy.signals.map(signal => evalSignal(signal, readings, at));
    const front = frontRed(foldTable(council.policy, verdicts, council.owners));
    if (mode === 'healthy') {
      expect(candidate?.cause_key).toBe('hq-overload-infra');
      expect(front).toMatchObject({ red: ['hq-overload-infra'], owner: 'GUARDIAN' });
    } else expect(front?.red).toContain('lands_per_hour');
    if (mode === 'hq_load') expect(row.probes.hq_load).toMatchObject({ ok: false, error: expect.stringContaining('injected HQ read failure') });
    if (mode === 'refusals') expect(row.probes.refusals).toMatchObject({ ok: false, error: expect.stringContaining('injected pregate read failure') });
    if (mode === 'healthy') {
      expect(row.probes.hq_load.ok).toBe(true);
      expect(row.probes.refusals.ok).toBe(true);
      expect(row.metrics.hq_overloaded).toBe(1);
      expect(row.metrics.infra_red_ratio).toBe(1);
    }
    if (mode === 'empty') {
      expect(row.metrics.infra_red_ratio).toBeNull();
      expect(row.probes.world).toMatchObject({ ok: true, absence: 'no host load signals' });
      expect(row.probes.refusals).toMatchObject({ ok: true, absence: 'no refusal signals' });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('turning the HQ rule off restores the council landing selection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-hq-off-'));
  try {
    const policy = { ...config.policy, hq_overload_infra: { ...config.policy.hq_overload_infra!, enabled: false } };
    const facts = await observe(root, at, { ...config, policy }, {
      world: () => ({ ok: true, at: new Date(at).toISOString(), rows: [] }),
      hqLoad: () => 1.6, refusals: () => [{ cls: 'infra' }], idle: async () => null,
      jobKindZeroSuccess: async () => [], gitLog: () => ({ status: 0, stdout: '' }), followUps: false, env: {},
    });
    expect(facts.metrics.hq_overload_infra).toBe(0);
    expect(decide(facts, policy, config.risk, config.targets, config.owners).candidates[0]?.cause_key).toBe('lands_per_hour');
    const meter = await meterOnce(root, at, { observe: async () => facts }, { ...config, policy });
    const council = loadCouncil();
    const verdicts = council.policy.signals.map(signal => evalSignal(signal, { doctor: { ok: true, value: meter } }, at));
    expect(frontRed(foldTable(council.policy, verdicts, council.owners))?.red).toContain('lands_per_hour');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
