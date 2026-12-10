import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { moveCase, openCase, readCases } from '../../../kit/case-ledger/index.js';
import { readMemory, readQueueTreatmentEvents } from '../../../kit/immune/memory-ledger.js';
import { parseVaccines, vaccineEvents } from '../../../kit/immune/vaccine.js';
import { parse as parseYaml } from 'yaml';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { parseQueue, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const at = new Date('2026-12-08T00:02:00.000Z');
const sourceAt = '2026-12-08T00:00:00.000Z';
// the T-memory's sim replay sha is verified as a commit of this checkout (the live door's default check)
const replaySha = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

async function run(ctx: SimWorldScenarioContext, edge: boolean): Promise<SimWorldScenarioOutcome> {
  return runWith(ctx, edge, null);
}

/** vaccine = 'shipped' (immune.yaml vaccines[] as shipped) · 'unproven' (same row, proof sha not in history) — no prior case. */
async function runWith(ctx: SimWorldScenarioContext, edge: boolean, vaccine: 'shipped' | 'unproven' | null): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const dir = join(root, 'land-graph');
  const queueFile = join(dir, 'train', 'hq-lane.queue');
  const ledgerFile = join(dir, 'train.jsonl');
  mkdirSync(join(dir, 'train'), { recursive: true });
  const pr = 17000 + ctx.seed;
  const source = JSON.stringify({ at: sourceAt, event: 'train.serve-done', cars: [pr], landed: [], culprits: [], refused: [], requeued: [pr] });
  writeFileSync(ledgerFile, `${source}\n`);
  writeFileSync(join(dir, 'ledger.jsonl'), '');
  writeFileSync(queueFile, edge ? `${pr}|fixture\n` : '');
  // a prior recovery of another car, delivered the live way: an immune-queue receipt case the pulse folds into T-memory
  const prior = String(pr + 1_000_000); const priorAt = new Date('2026-12-07T00:00:00.000Z');
  if (!vaccine) openCase(root, { domain: 'immune-queue', id: `queue:${prior}:fixture`, subject: 'fixture prior recovery', owner: 'TRAIN-MANAGER', slaMin: 60, by: 'GUARDIAN', why: 'fixture prior recovery',
    meta: { signature: { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: prior }, treatment: { action: 'requeue', target: prior, undo: 'drop-row' }, outcome: 'success', at: priorAt.toISOString(), eventId: 'fixture-prior-recovery', reason: 'fixture prior recovery', simReplaySha: replaySha } }, priorAt);
  if (!vaccine) moveCase(root, 'immune-queue', `queue:${prior}:fixture`, 'resolved', { by: 'GUARDIAN', why: 'fixture' }, priorAt);
  // ELAN-IMMUNE-OBSERVE-PATROL: a fresh federation has no memory — the shipped vaccine is the only thing that arms it
  const shipped = parseVaccines(parseYaml(readFileSync(join(repo, 'graphs/policies/immune.yaml'), 'utf8'))).vaccines;
  const vaccines = vaccine === 'unproven' ? shipped.map(v => ({ ...v, proof_sha: 'f'.repeat(40) })) : shipped;
  const vaccineRows = () => (vaccine ? vaccineEvents(vaccines) : []);
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const view: GuardianView = { now: at, probes: [], procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
  const deps: PulseDeps = { stateRoot: root, now: at, memory, probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post: () => 1, heavy: () => ({ view, ports, close: () => {} }), beat: () => {}, onlySub: 'patrol', treatmentEvents: () => [...vaccineRows(), ...readQueueTreatmentEvents(root)] };
  let patrolRan = false;
  const patrol = () => { const result = runResidentPulse(deps); patrolRan = result.spawned.includes('patrol') && !!result.subResult; };
  if (edge) {
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    const car: Car = { pr, head: 'a'.repeat(40), files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
    let queue: QueueLine[] = [{ pr, note: 'fixture' }];
    let finished = false;
    await serveQueue({ queue: { read: () => queue, take: prs => { queue = queue.filter(q => !prs.includes(q.pr)); writeFileSync(queueFile, ''); }, requeue: rows => { queue = [...rows, ...queue]; } }, resolve: async () => ({ cars: [car], skipped: [] }),
      runTrain: async () => { appendFileSync(ledgerFile, `${JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'train.compose', cls: 'A', cars: [pr] })}\n`); patrol(); const result = emptyTrainResult(); result.status = 'done'; result.landed.push({ pr, head: car.head, train: 1 }); return result; },
      ledger: row => { appendFileSync(ledgerFile, `${JSON.stringify({ at: '2026-12-08T00:01:30.000Z', ...row })}\n`); if (row.event === 'train.serve-done') finished = true; }, wait: async () => {}, stop: () => finished }, policy);
  } else {
    patrol();
  }
  const matchingCases = () => readCases(root, 'immune-queue').filter(c => c.meta.signature && (c.meta.signature as { target?: unknown }).target === String(pr));
  const matching = matchingCases();
  const receipt = matching.find(c => c.meta.outcome === 'success')?.meta;
  const rawQueue = readFileSync(queueFile, 'utf8');
  const queue = parseQueue(rawQueue);
  const rawCount = rawQueue.split('\n').filter(line => Number(line.split('|')[0]) === pr).length;
  const originalEvidence = (receipt?.evidence as { line?: unknown } | undefined)?.line === source;
  const requeueReceipt = receipt?.requeueReceipt as { verified?: unknown; pr?: unknown; line?: unknown } | undefined;
  const verifiedReceipt = requeueReceipt?.verified === true && requeueReceipt.pr === pr && typeof requeueReceipt.line === 'string' && rawQueue.split('\n').includes(requeueReceipt.line);
  const refused = matching.some(c => c.meta.decision === 'refused' && c.meta.reason === 'in-flight');
  let staleRefused = false;
  if (!edge && ctx.scenarioId === 'ELAN-IMMUNE-T0-WIRE') {
    appendFileSync(ledgerFile, `${JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'train.serve-done', cars: [pr], landed: [pr], culprits: [], refused: [], requeued: [] })}\n`);
    writeFileSync(queueFile, '');
    patrol();
    const after = matchingCases();
    staleRefused = after.filter(c => c.meta.outcome === 'success').length === 1
      && after.some(c => c.meta.decision === 'refused' && c.meta.reason === 'subsequently-landed')
      && parseQueue(readFileSync(queueFile, 'utf8')).every(q => q.pr !== pr);
  }
  if (vaccine) {
    const armed = readMemory(root).some(r => r.kind === 't-memory' && String(r.body.eventId ?? '').startsWith('vaccine:'));
    const unarmedRefusal = matching.some(c => c.meta.decision === 'refused' && c.meta.reason === 'replay-unverified');
    const okV = patrolRan && armed && (vaccine === 'shipped'
      ? queue.filter(q => q.pr === pr).length === 1 && rawCount === 1 && !!receipt && originalEvidence && verifiedReceipt
      : rawCount === 0 && !receipt && unarmedRefusal);
    ctx.recorder.event('immune.vaccine', { pr, vaccine, patrolRan, armed, queued: rawCount, cases: matching.length, verifiedReceipt, unarmedRefusal });
    return okV ? { ok: true } : { ok: false, reason: 'guardian-immune-vaccine', diff: `vaccine=${vaccine} ran=${patrolRan} armed=${armed} queued=${rawCount} cases=${matching.length} verifiedReceipt=${verifiedReceipt} unarmedRefusal=${unarmedRefusal}` };
  }
  const ok = patrolRan && (edge ? refused && !receipt && rawCount === 0 : queue.filter(q => q.pr === pr).length === 1 && rawCount === 1 && !!receipt
    && originalEvidence && verifiedReceipt && (ctx.scenarioId !== 'ELAN-IMMUNE-T0-WIRE' || staleRefused));
  ctx.recorder.event('immune.queue-patrol', { pr, edge, patrolRan, queued: rawCount, cases: matching.length, originalEvidence, verifiedReceipt, refused, staleRefused });
  return ok ? { ok: true } : { ok: false, reason: 'guardian-immune-queue', diff: `guardian patrol: edge=${edge} ran=${patrolRan} queued=${rawCount} cases=${matching.length} originalEvidence=${originalEvidence} verifiedReceipt=${verifiedReceipt} refused=${refused} staleRefused=${staleRefused}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ELAN-IMMUNE-T0-WIRE', title: 'Guardian restores a lost requeued car', engines: ['graph'], run: ctx => run(ctx, false) },
  { id: 'ELAN-IMMUNE-T0-WIRE-EDGE', title: 'Guardian leaves an in-flight car alone', engines: ['graph'], run: ctx => run(ctx, true) },
  { id: 'ELAN-IMMUNE-T0-WIRE-EVENT', title: 'Test-universe completion and queue loss', engines: ['graph'], run: ctx => run(ctx, false) },
  { id: 'ELAN-IMMUNE-VACCINE-LIVE', title: 'Empty memory armed by the shipped vaccine restores the first lost car', engines: ['graph'], run: ctx => runWith(ctx, false, 'shipped') },
  { id: 'ELAN-IMMUNE-VACCINE-LIVE-EDGE', title: 'An unproven vaccine leaves the memory unarmed — no treatment', engines: ['graph'], run: ctx => runWith(ctx, false, 'unproven') },
];
