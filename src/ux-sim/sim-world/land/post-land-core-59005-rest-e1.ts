// POST-LAND-CORE-59005-REST-E1 — a normal operating step keeps its result outside the undo failure.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import type { OperationalExecutor } from '../../../graph-runner/ta-execute-handler.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { defaultStepDoorExecutor } from '../../../kit/grid/ops-step.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as repairedPiece } from '../fleet/grid-step-undo-really-runs.js';
import { simWorldScenarios as realEntryRepair } from './post-land-core-59005-rest-c1.js';
import { plainWork } from '../fleet/grid-work-envelope.js';

const NOW = 1800000000000;
const git = (cwd: string, ...args: string[]) => execFileSync(
  'git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd, encoding: 'utf8' },
).trim();

function normalEnvelope(): WorkEnvelope {
  return plainWork({
    kind: 'ordinary-step',
    do: 'Apply later device change',
    verb: 'execute',
    gives: 'ops-action',
    done: [{ id: 'D1', text: 'the later device change is applied' }],
    inputs: [], write: [], result: 'step', never: ['Never run without a sealed undo rehearsal.'], ask: 'Apply later device change',
    step: {
      door: 'verb-execute', action: 'device.later', params: { key: 'value' },
      undo: { door: 'verb-execute', action: 'device.restore', params: { key: 'value', value: 'before' } }, undoTried: true,
    },
  });
}

function receiptFor(dir: string, envelope: WorkEnvelope): Record<string, unknown> | undefined {
  return readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>)
    .find(row => row.envelope === envelopeId(envelope) && row.settled !== 'unread');
}

async function runNormalStep(root: string): Promise<{ readonly done: number; readonly settled: unknown; readonly device: string }> {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q'); writeFileSync(join(repo, 'README.md'), 'sim'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const device = join(root, 'device.json'); writeFileSync(device, JSON.stringify({ value: 'before' }));
  const step = normalEnvelope();
  const calls: string[] = [];
  const executeStep = defaultStepDoorExecutor({ stateRoot: root, executors: {
    'device.later': ((req) => {
      calls.push(req.action); writeFileSync(device, JSON.stringify({ value: 'later' }));
      return { ok: true, outcome: 'done', result: { applied: true }, undo: req.undo };
    }) as OperationalExecutor,
  } });
  const dir = join(root, 'normal'); mkdirSync(dir);
  const rehearsalCalls: string[] = [];
  const rehearsalDevice = join(root, 'rehearsal-device.json');
  writeFileSync(rehearsalDevice, JSON.stringify({ value: 'later' }));
  const rehearsal = defaultStepDoorExecutor({ stateRoot: join(root, 'rehearsal'), executors: {
    'device.restore': ((req) => {
      rehearsalCalls.push(req.action);
      writeFileSync(rehearsalDevice, JSON.stringify({ value: req.params.value }));
      return { ok: true, outcome: 'done', result: { restored: true }, undo: req.undo };
    }) as OperationalExecutor,
  } });
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'normal', captain: 'captain', base, places: 1, tries: 1, envelopes: [step] }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'normal', captain: 'captain', until: NOW + 3600000 }));
  const end = await captainHere(dir, repo, { now: () => NOW, see: async () => new Map(), batch: async () => [], executeStep, rehearsal: { executeStep: rehearsal } });
  if (rehearsalCalls.join(',') !== 'device.restore') throw new Error(`rehearsal calls=${rehearsalCalls.join(',')}`);
  const rehearsed = (JSON.parse(readFileSync(rehearsalDevice, 'utf8')) as { value: unknown }).value;
  if (rehearsed !== 'before') throw new Error(`rehearsal did not restore its device: ${String(rehearsed)}`);
  const receipt = receiptFor(dir, step);
  if (calls.join(',') !== 'device.later' || receipt?.settled !== 'taken' || end.done !== 1) {
    throw new Error(`normal input changed: calls=${calls.join(',')} settled=${String(receipt?.settled)} done=${end.done}`);
  }
  const beforeReplay = readFileSync(join(dir, 'receipts.jsonl'), 'utf8');
  await captainHere(dir, repo, { now: () => NOW, see: async () => new Map(), batch: async () => [], executeStep, rehearsal: { executeStep: rehearsal } });
  const afterReplay = readFileSync(join(dir, 'receipts.jsonl'), 'utf8');
  if (calls.join(',') !== 'device.later' || rehearsalCalls.join(',') !== 'device.restore' || afterReplay !== beforeReplay) {
    throw new Error(`replay repeated work or changed receipts: calls=${calls.join(',')} rehearsal=${rehearsalCalls.join(',')}`);
  }
  return { done: end.done, settled: receipt?.settled, device: (JSON.parse(readFileSync(device, 'utf8')) as { value: string }).value };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-59005-REST-E1',
  title: 'A normal operating step keeps its result outside the undo failure',
  async run(ctx) {
    try {
      const repaired = repairedPiece.find(row => row.id === 'GRID-STEP-UNDO-REALLY-RUNS');
      if (!repaired) return simWorldFailure('the delivered 59005 proof piece is missing', 'GRID-STEP-UNDO-REALLY-RUNS');
      const repairedResult = await repaired.run(ctx);
      if (!repairedResult.ok) return simWorldFailure('the delivered 59005 proof piece changed', JSON.stringify(repairedResult));
      const realEntry = realEntryRepair.find(row => row.id === 'POST-LAND-CORE-59005-REST-C1');
      if (!realEntry) return simWorldFailure('the real captain entry repair is missing', 'POST-LAND-CORE-59005-REST-C1');
      const realEntryResult = await realEntry.run(ctx);
      if (!realEntryResult.ok) return simWorldFailure('the real captain entry repair failed', JSON.stringify(realEntryResult));
      const normal = await runNormalStep(join(ctx.universeRoot, 'normal-input'));
      ctx.recorder.event('post.land.core.59005.rest.e1', {
        deliveredPiece: repairedResult.ok,
        normalDone: normal.done,
        normalSettled: normal.settled,
        normalDevice: normal.device,
      });
      if (normal.done !== 1 || normal.settled !== 'taken') {
        return simWorldFailure('an input outside the reported failure no longer keeps its result', JSON.stringify(normal));
      }
      if (normal.device !== 'later') {
        return simWorldFailure('the normal input did not reach its real device door', JSON.stringify(normal));
      }
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure(`normal input changed outside the reported failure: ${String(error instanceof Error ? error.message : error)}`, String(error instanceof Error ? error.stack ?? error.message : error));
    }
  },
}];
