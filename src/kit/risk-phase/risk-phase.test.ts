// RISK-PHASE-PROTOCOL — focused tests of the pure kit and the observe-only guard. Expected values are independent literals.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseJobKinds } from '../gate-desk/index.js';
import { extractSource, foldPhases, guardShim, judgeStage, parseRiskPolicy, recoveryStreak, replyFields, samplesSince, type RiskRow } from './index.js';

const REPO = join(import.meta.dir, '../../..');
const policy = parseRiskPolicy(parseYaml(readFileSync(join(REPO, 'graphs/policies/risk-phase.yaml'), 'utf8')));

test('the shipped policy parses · seven respondents · deadline 10 · recovery 2', () => {
  expect(policy.report.respondents).toEqual(['DSP', 'GUARDIAN', 'TRAIN-MANAGER', 'JUDGE-BUTLER', 'REL', 'TC', 'BRD']);
  expect(policy.report.deadlineMin).toBe(10);
  expect(policy.close.recoverConsecutive).toBe(2);
  expect(policy.dryrun.skipPulsePhases).toEqual(['release-window']);
  expect(policy.open.incidentKeyPrefix).toBe('kpi-drop:');
});

test('a policy without a number is refused (no invented default)', () => {
  const doc = parseYaml(readFileSync(join(REPO, 'graphs/policies/risk-phase.yaml'), 'utf8')) as Record<string, Record<string, unknown>>;
  delete doc.report!.deadline_min;
  expect(() => parseRiskPolicy(doc)).toThrow('report.deadline_min');
});

test('job-kinds.yaml declares risk-dryrun on the requester room', () => {
  const k = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8')).kinds.get('risk-dryrun');
  expect(k?.room).toBe('requester');
  expect(k?.dedupe).toEqual(['phase']);
  expect(k?.wired).toBe(true);
});

test('extractSource: fields by path (a list → its length) · dists count exact field values', () => {
  const land = policy.sources.find(s => s.id === 'land')!;
  const r = extractSource(land, { ok: true, out: JSON.stringify({ mode: 'live', slots: 8, ready: 3, gateRefused: 4, incidents: { open: 2 },
    latest: [{ action: 'refuse', cls: 'ratchet-preflight' }, { action: 'refuse', cls: 'ratchet-preflight' }, { action: 'refuse', cls: 'tsc' }, { action: 'wait', cls: 'no-receipt' }] }) });
  expect(r.fields).toEqual({ mode: 'live', slots: 8, ready: 3, gate_refused: 4, incidents_open: 2 });
  expect(r.dists.refusals).toEqual({ 'ratchet-preflight': 2, tsc: 1 });
  expect(r.dists.waits).toEqual({ 'no-receipt': 1 });
  expect(extractSource(land, { ok: false, out: '', error: 'exit 1' })).toEqual({ ok: false, error: 'exit 1', fields: {}, dists: {}, raw: null });
});

test('judgeStage: blocked_if on a structured field · an unreadable field is «unknown», not blocked', () => {
  const judge = policy.dryrun.stages.find(s => s.id === 'judge')!;
  expect(judgeStage(judge, { ok: true, out: JSON.stringify({ verdict: { judgeReadiness: { verifiedSignable: 0 } } }) }).blocked).toBe(true);
  expect(judgeStage(judge, { ok: true, out: JSON.stringify({ verdict: { judgeReadiness: { verifiedSignable: 3 } } }) }).blocked).toBe(false);
  expect(judgeStage(judge, { ok: true, out: '{}' }).blocked).toBe(null);
});

test('recovery: samples closer than sample_gap_min do not count twice · the streak resets on a low sample', () => {
  const t = { landsPerHour: 20, greensPerHour: 10 };
  const v = [
    { at: '2026-12-02T13:00:00.000Z', lands: 20, greens: 10 },
    { at: '2026-12-02T13:10:00.000Z', lands: 25, greens: 12 }, // 10 min later — the same hour, not a new sample
    { at: '2026-12-02T14:00:00.000Z', lands: 4, greens: 1 },
    { at: '2026-12-02T15:00:00.000Z', lands: 22, greens: 10 },
    { at: '2026-12-02T16:00:00.000Z', lands: 20, greens: 11 },
  ];
  expect(samplesSince(v, '2026-12-02T12:00:00.000Z', 50).map(x => x.at.slice(11, 16))).toEqual(['13:00', '14:00', '15:00', '16:00']);
  expect(recoveryStreak(policy, v, '2026-12-02T12:00:00.000Z', t)).toBe(2);
  expect(recoveryStreak(policy, v.slice(0, 4), '2026-12-02T12:00:00.000Z', t)).toBe(1);
});

test('a mail reply maps to the form by line position', () => {
  expect(replyFields('착지 3/h\nland-ratchet\n래칫 주인 지정\n오늘 안')).toEqual({ kpi: '착지 3/h', blocked: 'land-ratchet', decision: '래칫 주인 지정 · 오늘 안' });
  expect(replyFields('한 줄만')).toEqual({ kpi: '한 줄만', blocked: '', decision: '' });
});

test('foldPhases: one open phase · the first report per seat counts · close ends it', () => {
  const b = { v: 1 as const, phase: 'risk-a', by: 'COS' };
  const rows: RiskRow[] = [
    { ...b, type: 'open', at: '2026-12-02T13:00:00.000Z', incident: 'kpi-drop:x', incidentAt: '2026-12-02T12:59:00.000Z', why: 'w' },
    { ...b, type: 'report', at: '2026-12-02T13:01:00.000Z', from: 'DSP', kpi: 'first', blocked: '', decision: '', via: 'cli' },
    { ...b, type: 'report', at: '2026-12-02T13:02:00.000Z', from: 'DSP', kpi: 'second', blocked: '', decision: '', via: 'cli' },
  ];
  const f = foldPhases(rows);
  expect(f.active?.id).toBe('risk-a');
  expect(f.active?.reports.DSP?.kpi).toBe('first');
  expect(foldPhases([...rows, { ...b, type: 'close', at: '2026-12-02T15:00:00.000Z', why: 'r', mailId: null }]).active).toBe(null);
});

test('the observe-only guard refuses git push and gh merge, records them, and passes reads through', () => {
  const dir = mkdtempSync(join(tmpdir(), 'risk-guard-'));
  try {
    const realGit = Bun.which('git')!;
    const shim = join(dir, 'git'); writeFileSync(shim, guardShim('git', realGit)); chmodSync(shim, 0o755);
    const fakeGh = join(dir, 'real-gh'); writeFileSync(fakeGh, '#!/bin/sh\necho gh-ran "$@"\n'); chmodSync(fakeGh, 0o755);
    const gh = join(dir, 'gh'); writeFileSync(gh, guardShim('gh', fakeGh)); chmodSync(gh, 0o755);
    const log = join(dir, 'refused.log');
    const env = { ...process.env, RISK_DRYRUN_REFUSED: log };
    const rc = (cmd: string, args: string[]): number => { try { execFileSync(cmd, args, { env, stdio: 'pipe' }); return 0; } catch (e) { return (e as { status: number }).status; } };
    expect(rc(shim, ['push', 'origin', 'HEAD:main'])).toBe(97);
    expect(rc(gh, ['pr', 'merge', '42', '--squash'])).toBe(97);
    expect(rc(gh, ['api', '-X', 'PUT', 'repos/o/r/pulls/42/merge'])).toBe(97);
    expect(rc(shim, ['--version'])).toBe(0);
    expect(execFileSync(gh, ['pr', 'view', '42'], { env, encoding: 'utf8' }).trim()).toBe('gh-ran pr view 42');
    expect(existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []).toEqual(['git push origin HEAD:main', 'gh pr merge 42 --squash', 'gh api -X PUT repos/o/r/pulls/42/merge']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
