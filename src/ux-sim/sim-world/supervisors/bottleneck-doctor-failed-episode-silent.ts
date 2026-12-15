import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cycle, doctorHome, verify } from '../../../kit/bottleneck-doctor/cycle.js';
import { decide, draft, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { livePorts, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-DOCTOR-FAILED-EPISODE-SILENT',
  title: 'A failed review hold opens one new prescription in the COS ledger',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = doctorHome(root);
    const { policy, risk, targets, owners } = loadDoctor();
    const at = Date.parse('2026-12-14T13:18:00Z');
    const opened = Date.parse('2026-12-14T01:27:00Z');
    const facts: Facts = { at, throughputAt: null, overloadedHosts: [], metrics: { review_held_prs: 27 },
      risk: { at: new Date(at).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } };
    const candidate = decide(facts, policy, risk, targets, owners).candidates[0];
    const original = draft(candidate, opened, policy);
    if (!original) return { ok: false, diff: 'Review hold did not produce the initial draft' };
    mkdirSync(home, { recursive: true });
    mkdirSync(join(root, 'cos'), { recursive: true });
    const ledger = join(root, 'cos', 'prescriptions.jsonl');
    const id = 'review-hold@2026-12-14T01:27:00.000Z';
    writeFileSync(ledger, JSON.stringify({ ...original, id, issued_by: 'BOTTLENECK-DOCTOR', state: 'failed', history: [] }) + '\n');
    writeFileSync(join(home, 'state.json'), JSON.stringify({
      episodes: [{ ...original, id, opened, checked: Date.parse('2026-12-14T05:27:00Z'),
        hosts: [], failures: 2, state: 'failed', notified: true }], sample: null, missed: 0,
    }));

    const ports = livePorts(root, at);
    verify(root, facts, policy, ports);
    const report = cycle(root, facts, candidate, draft(candidate, at, policy), policy, ports);
    verify(root, facts, policy, ports);
    const prescriptions = readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    const row = prescriptions[1];
    const observation = JSON.parse(readFileSync(join(home, 'observations.jsonl'), 'utf8'));
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).episodes[0];
    const actual = { cause: report.cause, outcome: observation.outcome, rung: observation.rung,
      previousOwner: observation.previous_owner, newOwner: observation.new_owner, deadline: observation.deadline_at,
      ledgerStates: prescriptions.map(row => row.state), owner: row?.owner, policyAction: row?.action, rowDeadline: row?.due_at,
      state: state.state, failures: state.failures };
    const expected = { cause: 'review-hold', outcome: 'escalated', rung: 2,
      previousOwner: 'REVIEW-LOOP', newOwner: 'REVIEW-LOOP', deadline: '2026-12-14T13:48:00.000Z',
      ledgerStates: ['failed', 'open'], owner: 'REVIEW-LOOP',
      policyAction: 'Launch a manual repair round for R1 core FAIL PRs and smart-merge clear PRs blocked only by merge conflicts.',
      rowDeadline: '2026-12-14T13:48:00.000Z', state: 'open', failures: 0 };
    ctx.recorder.event('doctor-escalation', actual);
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'The failed review hold did not open one new prescription', diff: JSON.stringify({ actual, expected }) };
  },
}];
