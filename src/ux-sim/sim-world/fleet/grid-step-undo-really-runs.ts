// GRID-STEP-UNDO-REALLY-RUNS — evidence through the shipped captain entry.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import type { OperationalExecutor } from '../../../graph-runner/ta-execute-handler.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { defaultStepDoorExecutor } from '../../../kit/grid/ops-step.js';
import { writeOperatingUndoRecord } from '../../../kit/undo-records/operating.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = 1800000000000;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd, encoding: 'utf8' }).trim();

type StepSpec = { action: string; params: Record<string, unknown>; undo: { door: string; action: string; params: Record<string, unknown> } };
function envelope(name: string, kind: string, spec: StepSpec, undoTried = true): WorkEnvelope {
  return plainWork({ kind, do: name, verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: `${name} completed` }], inputs: [], write: [], result: 'step', never: ['Never run without a sealed undo rehearsal.'], ask: name, step: { door: 'verb-execute', ...spec, undo: spec.undo, undoTried } });
}
function record(root: string, step: WorkEnvelope['step'], scene: string): void {
  assert(step);
  writeOperatingUndoRecord(root, { kind: 'operating-step-undo', door: step.door, action: step.action, params: step.params ?? {}, undo: step.undo!, restored: true, scene, at: new Date(NOW).toISOString() });
}
function rows(dir: string): Record<string, unknown>[] {
  return readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
}
async function runScene(root: string): Promise<Record<string, unknown>> {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q'); writeFileSync(join(repo, 'README.md'), 'sim'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); const base = git(repo, 'rev-parse', 'HEAD');
  const device = join(root, 'device.json'); const put = (value: string) => writeFileSync(device, JSON.stringify({ value })); const get = () => (JSON.parse(readFileSync(device, 'utf8')) as { value: string }).value; put('before');
  let failUndo = false; const calls: string[] = [];
  const executeStep = defaultStepDoorExecutor({ stateRoot: root, executors: {
    'device.change': ((req) => { calls.push(req.action); put('changed'); return { ok: false, outcome: 'failed', result: {}, error: 'device change failed', undo: req.undo }; }) as OperationalExecutor,
    'device.restore': ((req) => { calls.push(req.action); if (failUndo) return { ok: false, outcome: 'failed', result: {}, error: 'restore port unavailable' }; put('before'); return { ok: true, outcome: 'done', result: { restored: true }, undo: req.undo }; }) as OperationalExecutor,
    'device.later': ((req) => { calls.push(req.action); put('later'); return { ok: true, outcome: 'done', result: { applied: true }, undo: req.undo }; }) as OperationalExecutor,
  } });
  const change = envelope('Change device', 'one-kind', { action: 'device.change', params: { key: 'value', value: 'changed' }, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'value', value: 'before' } } });
  const later = envelope('Later device change', 'one-kind', { action: 'device.later', params: { key: 'value' }, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'value', value: 'before' } } });
  const other = envelope('Other kind', 'other-kind', { action: 'device.later', params: { key: 'value' }, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'value', value: 'before' } } });
  const dir = join(root, 'chunk'); mkdirSync(dir);
  for (const e of [change, later, other]) record(dir, e.step, 'fleet/GRID-STEP-UNDO-REALLY-RUNS');
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'undo', captain: 'captain', base, places: 1, tries: 1, envelopes: [change, later, other] })); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'undo', captain: 'captain', until: NOW + 3600000 }));
  const end = await captainHere(dir, repo, { now: () => NOW, see: async () => new Map(), batch: async () => [], executeStep });
  const firstRows = rows(dir); const row = (e: WorkEnvelope) => firstRows.find(r => r.envelope === envelopeId(e) && r.settled !== 'unread');
  assert.equal(row(change)?.settled, 'stuck', `C1 expected stuck, observed ${String(row(change)?.settled)}`); assert.equal(row(change)?.undone, true, `C1 expected undo, observed ${String(row(change)?.undone)}`); assert.equal(get(), 'later', `C1 expected later state to be literal before/then later, observed ${get()}`); assert.deepEqual(calls, ['device.change', 'device.restore', 'device.later'], `C1 expected captain door sequence, observed ${calls.join(',')}`);
  assert.equal(row(later)?.settled, 'stuck', `U1 expected same kind stopped, observed ${String(row(later)?.settled)}`); assert.match(String(row(later)?.why), /stopped kind 'one-kind'/u, `U1 expected stopped reason, observed ${String(row(later)?.why)}`); assert.equal(row(other)?.settled, 'taken', `U1 expected other kind to run, observed ${String(row(other)?.settled)}`);

  // E1: the captain's own undo executor fails; one owner line is written and no success is emitted.
  failUndo = true; const failDir = join(root, 'undo-fails'); mkdirSync(failDir); const failed = envelope('Undo failure', 'undo-fails', { action: 'device.change', params: { key: 'value', value: 'changed' }, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'value', value: 'before' } } }); const next = envelope('Should stop', 'undo-fails', { action: 'device.later', params: {}, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'value', value: 'before' } } }); for (const e of [failed, next]) record(failDir, e.step, 'fleet/GRID-STEP-UNDO-REALLY-RUNS'); writeFileSync(join(failDir, 'chunk.json'), JSON.stringify({ batch: 'undo-fail', captain: 'captain', base, places: 1, tries: 1, envelopes: [failed, next] })); writeFileSync(join(failDir, 'lease.json'), JSON.stringify({ batch: 'undo-fail', captain: 'captain', until: NOW + 3600000 })); await captainHere(failDir, repo, { now: () => NOW, see: async () => new Map(), batch: async () => [], executeStep }); const failedRows = rows(failDir); const failedRow = failedRows.find(r => r.envelope === envelopeId(failed) && r.settled !== 'unread'); assert.equal(failedRow?.settled, 'stuck', `E1 expected stuck, observed ${String(failedRow?.settled)}`); assert.equal(failedRow?.undone, false, `E1 expected undone=false, observed ${String(failedRow?.undone)}`); assert.match(String(failedRow?.why), /restore port unavailable/u, `E1 expected restore reason, observed ${String(failedRow?.why)}`); assert.equal(failedRows.filter(r => r.settled === 'taken').length, 0, `E1 expected no success, observed ${failedRows.filter(r => r.settled === 'taken').length}`); assert.equal(readFileSync(join(failDir, 'owner-notifications.jsonl'), 'utf8').trim().split('\n').length, 1, 'E1 expected one owner notification');

  // E2: the caller's undoTried word and a record for different params are both refused before execution.
  const gateDir = join(root, 'gate'); mkdirSync(gateDir); const mismatch = envelope('Mismatch', 'gate', { action: 'device.change', params: { key: 'other' }, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'before' } } }); const onlyWord = envelope('Only caller word', 'gate', { action: 'device.change', params: { key: 'word' }, undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'before' } } }); record(gateDir, { ...mismatch.step!, params: { key: 'different' } }, 'fleet/GRID-STEP-UNDO-REALLY-RUNS'); writeFileSync(join(gateDir, 'chunk.json'), JSON.stringify({ batch: 'gate', captain: 'captain', base, places: 1, tries: 1, envelopes: [mismatch, onlyWord] })); writeFileSync(join(gateDir, 'lease.json'), JSON.stringify({ batch: 'gate', captain: 'captain', until: NOW + 3600000 })); await captainHere(gateDir, repo, { now: () => NOW, see: async () => new Map(), batch: async () => [], executeStep }); const gateRows = rows(gateDir); for (const e of [mismatch, onlyWord]) assert.equal(gateRows.find(r => r.envelope === envelopeId(e) && r.settled !== 'unread')?.settled, 'refused', `E2 expected refusal for ${e.do}`);
  return { c1RestoredByCaptain: true, c2ExactSealedRecord: true, e1NoSuccess: true, e1OwnerLines: 1, e2Refused: 2, u1ThreeSteps: 3, observedStateAfterUndo: get(), endDone: end.done };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-STEP-UNDO-REALLY-RUNS', title: 'A captain really undoes a failed operating step', async run(ctx) { try { const seen = await runScene(ctx.universeRoot); ctx.recorder.event('grid.step_undo_really_runs', seen); return { ok: true as const }; } catch (error) { return simWorldFailure('expected captain undo restoration and refusal evidence, observed failure', String(error instanceof Error ? error.stack ?? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800)); } } }];
