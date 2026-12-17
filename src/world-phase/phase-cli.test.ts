import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defaultWorldPhasePolicyPath, readWorldPhase, worldPhaseRailRefusal } from './index.js';
import { runFedPhaseSet, runFedPhaseShow, type FedPhaseIo } from './phase-cli.js';

const POLICY = defaultWorldPhasePolicyPath(resolve(import.meta.dir, '../..'));
const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });

function io(): FedPhaseIo & { lines: string[]; errors: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'fed-phase-'));
  temps.push(dir);
  const lines: string[] = []; const errors: string[] = [];
  return { lines, errors, out: l => lines.push(l), err: l => errors.push(l), env: {}, path: join(dir, 'fed-state', 'facts.jsonl'), policyPath: POLICY };
}

test('WORLD-PHASE-PRODUCER-MISSING: no fact → rail closed and the refusal names the producer door', () => {
  const t = io();
  expect(runFedPhaseShow({ json: true }, t)).toBe(0);
  const shown = JSON.parse(t.lines[0]!) as { phase: string; source: string; rail: { open: boolean; why?: string } };
  expect(shown.phase).toBe('unknown');
  expect(shown.source).toBe('unknown');
  expect(shown.rail.open).toBe(false);
  expect(shown.rail.why).toContain('world.phase fact missing');
  expect(shown.rail.why).toContain('eln world-phase set <phase>');
});

test('WORLD-PHASE-PRODUCER-MISSING: --default writes default_phase dev-normal through the one writer · rail opens', () => {
  const t = io();
  expect(runFedPhaseSet(undefined, { default: true, source: 'RELEASE-ROCKET', ref: '0.4.16' }, t)).toBe(0);
  const row = JSON.parse(readFileSync(t.path!, 'utf8').trim()) as Record<string, unknown>;
  expect(row).toMatchObject({ type: 'phase', kind: 'world.phase', state: 'dev-normal', source: 'RELEASE-ROCKET', ref: '0.4.16' });
  expect(t.lines[0]).toBe('world.phase = dev-normal · by RELEASE-ROCKET (default_phase) · rail open');
  expect(worldPhaseRailRefusal(readWorldPhase({ path: t.path!, policyPath: POLICY }))).toBeNull();
});

test('WORLD-PHASE-PRODUCER-MISSING: a window phase closes rail with its name · the latest fact wins', () => {
  const t = io();
  expect(runFedPhaseSet('dev-normal', { source: 'OP' }, t)).toBe(0);
  expect(runFedPhaseSet('gate-window', { source: 'RELEASE-ROCKET' }, t)).toBe(0);
  expect(t.lines[1]).toContain('world.phase = gate-window · by RELEASE-ROCKET · rail closed — world phase gate-window does not allow rail installation');
  t.lines.length = 0;
  expect(runFedPhaseShow({}, t)).toBe(0);
  expect(t.lines[0]).toContain('world.phase = gate-window · source ledger · by RELEASE-ROCKET');
  expect(t.lines[1]).toContain('rail closed — world phase gate-window does not allow rail installation');
});

test('WORLD-PHASE-PRODUCER-MISSING: an unknown phase or phase ⊕ --default is refused and writes nothing', () => {
  const t = io();
  expect(runFedPhaseSet('dev', {}, t)).toBe(2);
  expect(t.errors[0]).toBe('fed phase set: unknown phase dev — one of land-flood · dev-normal · hard-rehearsal · gate-window · publish (or --default)');
  expect(runFedPhaseSet('publish', { default: true }, t)).toBe(2);
  expect(t.errors[1]).toBe('fed phase set: give a phase or --default, not both');
  expect(() => readFileSync(t.path!, 'utf8')).toThrow();
});

test('WORLD-PHASE-PRODUCER-MISSING: the writer falls back to ELANOUS_ACTOR · a broken ledger row reads as no fact', () => {
  const t = io();
  expect(runFedPhaseSet('publish', {}, { ...t, env: { ELANOUS_ACTOR: 'graph:release' } })).toBe(0);
  expect(t.lines[0]).toContain('world.phase = publish · by graph:release · rail closed');
  const broken = io();
  mkdirSync(dirname(broken.path!), { recursive: true });
  appendFileSync(broken.path!, '{not json\n');
  expect(worldPhaseRailRefusal(readWorldPhase({ path: broken.path!, policyPath: POLICY }))).toContain('world.phase fact missing');
});
