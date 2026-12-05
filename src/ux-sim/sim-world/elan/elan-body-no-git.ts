// SIM-WORLD elan · ELAN-BODY-NO-GIT-WORKDIR — the single-machine user's path (12-04 installed build aws2: from a plain folder every KD
// and research-brief body was refused «run inside a git checkout», and the same refusal spent all 10 runs without telling anyone).
//   ELAN-BODY-NO-GIT: a document Elan in a plain folder (no .git anywhere) grows its body in its own contract dir on the real
//     child-harness driver — git is never called, the envelope is delivered; only a code (PR) body still needs a checkout.
//   DOOR-PERMANENT-REFUSAL: the door refuses a part permanently (a code body outside a checkout) → the captain raises ONE owner card
//     for the reason however often the door refuses, spends no run on it, and «stop» ends the organ undelivered.
// Faked boundaries only: the brain's reply (a stand-in `eln graph run` process (HETERO-M1-WORKGRAPH-RUNTIME)) · git (every call is recorded and throws) · the door's
// answer and the owner's answer. The driver, the body selector, the workdir contract, the organ tick and the live driver are real.
import { mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bodyNeedsCheckout, loadChildHarnessEngineSettings } from '../../../worker/child-harness-graph.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { workerFleetPolicyPath, type FleetDriverPolicy } from '../../../worker/fleet.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveOrganDeps, type OrganHumanAsk } from '../../../kit/elan-organ/live.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const DELIVERS = `
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = process.env.ELANOUS_ELAN_ARTIFACTS;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'report.brief.md'), '# Brief\\n3 organs\\n');
writeFileSync(join(dir, 'report.brief.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'report.brief',
  kind: 'doc', title: 'brief', path: 'report.brief.md', producedBy: { elan: 'sim', template: 'report-writer', role: 'writer' },
  version: 1, facts: { headline_value: 3 } }));
process.stdout.write(JSON.stringify({ graphId: 'work-run-research', runId: 'r-sim', status: 'done', path: ['make-doc', 'verify', 'done'] }) + '\\n');
`;

export async function bodyNoGit(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'elan-no-git-'));
  try {
    const plain = join(dir, 'kd-plain'); // the person's plain folder: no .git here or above (tmpdir)
    const brain = join(dir, 'brain.cjs'); writeFileSync(brain, DELIVERS);
    const settings = loadChildHarnessEngineSettings(workerFleetPolicyPath());
    const needs = { document: bodyNeedsCheckout(settings, 'document'), data: bodyNeedsCheckout(settings, 'data'), code: bodyNeedsCheckout(settings, 'code') };
    const gitCalls: string[] = [];
    const host = { ...realChildHarnessHost, git: (cwd: string, args: readonly string[]): string => { gitCalls.push(`${cwd}: git ${args.join(' ')}`); throw new Error('no git here (plain folder)'); } };
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['false'], 'work-graph': [process.execPath, brain, '{work_input}'] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver(host, { afterDone: null });
    const workdir = resolveCurrentElanWorkdir({ run: `sim-no-git-${process.pid}-${Date.now()}`, repo: plain });
    let result: { ok: boolean } | null = null;
    const s = await d.spawn({ goal: 'Write the brief', owner: 'sim', params: { repo: plain, deliverable: 'document', workdir } }, policy,
      (e) => { if (e.kind === 'result') result = { ok: e.ok }; });
    for (let i = 0; i < 200 && !result; i++) await new Promise(r => setTimeout(r, 25));
    const end = d.end(s.ref);
    const cleaned = await d.cleanup?.(s.ref, policy);
    let files: string[] = [];
    try { for (const b of readdirSync(join(workdir.runDir, 'bodies'))) files.push(...readdirSync(join(workdir.runDir, 'bodies', b, workdir.layout.artifacts))); } catch { /* none */ }
    rmSync(workdir.runDir, { recursive: true, force: true });
    const observed = { needs, end: end ? { state: end.state, reason: end.reason } : null, gitCalls, files: files.sort(), cleaned, plainTouched: existsSync(plain) };
    if (needs.document || needs.data || !needs.code) return { ok: false, reason: `checkout rule wrong: ${JSON.stringify(needs)}`, observed };
    if (end?.state !== 'done') return { ok: false, reason: `the plain body did not deliver: ${end?.state} ${end?.reason}`, observed };
    if (gitCalls.length) return { ok: false, reason: `git was called in a plain folder: ${gitCalls[0]}`, observed };
    if (!files.includes('report.brief.artifact.json')) return { ok: false, reason: 'no envelope in the body artifacts dir', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function doorPermanentRefusal(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const organ = loadOrgans(REPO, shippedVerbCatalog().catalog, []).find(o => o.name === 'event-prep');
  if (!organ?.spec) return { ok: false, reason: 'event-prep did not load', observed: {} };
  const sp = organ.spec;
  let state: OrganState | null = null; let board = emptyBoard(); let clock = Date.parse('2026-12-04T00:00:00.000Z');
  const brain = { declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model' } as unknown as ElanBrain;
  const WHY = 'a code Elan works in a worktree of a git repo — /home/me/kd-plain is not a git checkout';
  const asks: OrganHumanAsk[] = []; let doorCalls = 0; let starts = 0; let answerAfter = 6;
  const events: { type: string; [k: string]: unknown }[] = [];
  const deps: LiveOrganDeps = {
    door: { async open() { doorCalls += 1; return { refused: `backend-failed: fleet sim: ${WHY}`, permanent: true }; }, release() { /* no lease store */ } },
    async start() { starts += 1; return { refused: 'never reached' }; },
    brainOf: () => brain,
    async tick(facts, now, tdeps) { const r = await organTick(sp, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
    emit: (l) => { events.push(l as unknown as { type: string }); },
    now: () => new Date(clock += 30_000),
    sleep: (ms) => new Promise(r => setTimeout(r, Math.min(ms, 2))),
    human: { ask: (q) => { asks.push(q); return { id: `D-${asks.length}` }; }, answer: () => (--answerAfter <= 0 ? { choice: 'stop', by: 'sim-owner' } : null) },
  };
  const units = [{ id: 'requirements', role: 'mice', goal: 'requirements table' }, { id: 'budget', role: 'admin', goal: 'budget sheet' }];
  const r = await driveLiveOrgan({ spec: sp, units, maxTicks: 60, tickEveryMs: 2 }, deps);
  const runs = events.filter(e => e.type === 'assign').map(e => String(e.text ?? '')).filter(t => /\(run \d+\/\d+\)/u.test(t));
  const lastRun = Math.max(0, ...runs.map(t => Number(/\(run (\d+)\//u.exec(t)?.[1] ?? 0)));
  const observed = { doorCalls, starts, asks: asks.map(a => `${a.node}:${a.problem}`), cards: events.filter(e => e.type === 'human.needed').length,
    stopped: events.some(e => e.type === 'organ.stopped'), delivered: r.delivered, note: r.note?.reason ?? null, lastRun };
  if (doorCalls < 3) return { ok: false, reason: `the door was asked only ${doorCalls} time(s) — the scene needs repeated refusals`, observed };
  if (asks.length !== 1) return { ok: false, reason: `${asks.length} owner card(s) for one refusal reason (want exactly 1)`, observed };
  if (asks[0]!.node !== 'world-blocked' || !asks[0]!.problem.includes('not a git checkout')) return { ok: false, reason: `the card does not name the refusal: ${asks[0]!.problem}`, observed };
  if (`${asks[0]!.situation} ${asks[0]!.problem}`.length > 240) return { ok: false, reason: 'the card overflows the decision ledger SCQA limit', observed };
  if (/budget/u.test(observed.note ?? '')) return { ok: false, reason: `the refusal spent the run budget: ${observed.note}`, observed };
  if (!observed.stopped || r.delivered) return { ok: false, reason: `«stop» did not end the organ undelivered (stopped ${observed.stopped} · delivered ${r.delivered})`, observed };
  return { ok: true, observed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BODY-NO-GIT',
  title: 'A document Elan in a plain folder delivers from its own contract dir — git is never called',
  async run(ctx) {
    const r = await bodyNoGit();
    ctx.recorder.event('body-no-git.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}, {
  id: 'DOOR-PERMANENT-REFUSAL',
  title: 'A permanent door refusal raises one owner card and spends no run — «stop» ends the organ undelivered',
  async run(ctx) {
    const r = await doorPermanentRefusal();
    ctx.recorder.event('door-permanent.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}];
