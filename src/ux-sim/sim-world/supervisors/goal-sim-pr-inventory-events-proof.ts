// GOAL-SIM-PR-INVENTORY-EVENTS-PROOF — Synthetic PR inventory events E1–E9 against real organs (PR-LIFECYCLE §4).
// Each event E1..E9 can be enabled separately or mixed (`events`), and each repair can be switched off (`repairOff`)
// to prove the scene goes RED when the repair is disabled.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { observeAxes } from '../../../kit/director-catch/axes.js';
import {
  cancelStaleHeadJobs, dispatchOnce, fileDeskStore, parseJobKinds, submit,
  type DeskStore, type JobKinds, type PrHeadFacts,
} from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { governGhRun, ghGovernorPolicyPath, parseGhGovernorPolicy, readLedgerWindow } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { roomy, spotFact, world } from '../ops/host-readiness-sandbox.js';
import { evalSignal, foldTable, frontRed, parseCouncilPolicy, resolveWants } from '../../../kit/pipeline-council/index.js';
import {
  applyTriage, livePrTriagePolicy, parsePrTriagePolicy, prAgingPolicyPath, triageIndex, triageRows,
  type PrTriagePolicy, type TriageEffects, type TriagePr,
} from '../../../kit/pr-aging/index.js';
import { livePrInventoryPolicy, prInventory, type InventoryPr } from '../../../kit/pr-aging/inventory.js';
import { observeSteward } from '../../../kit/pr-steward/observe.js';
import { prStewardPolicyPath } from '../../../kit/pr-steward/create-gate.js';
import { parseStewardPolicy, planStewardTick, runStewardTick, type StewardPolicy } from '../../../kit/pr-steward/tick.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { decideCourse, parseReviewRoundsPolicy, REVIEW_ROUNDS_POLICY_FILE, type CourseFacts } from '../../../kit/review-rounds/index.js';
import { liveStewardDeskSubmit } from '../../../resource-opt/steward-live.js';
import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export type InventoryEventId = 'E1' | 'E2' | 'E3' | 'E4' | 'E5' | 'E6' | 'E7' | 'E8' | 'E9';
export const ALL_INVENTORY_EVENTS: readonly InventoryEventId[] = ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9'];

export interface InventoryEventsConfig {
  readonly events?: readonly InventoryEventId[];
  readonly repairOff?: readonly InventoryEventId[];
}

const REPO = resolve(import.meta.dir, '../../../..');
const NOW = Date.parse('2026-12-19T12:00:00Z');
const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;
const sha = (n: number, salt = 'a'): string => `${salt}${String(n).padStart(4, '0')}`.padEnd(40, '0');

function checkE1(failures: string[], repairOn: boolean): Record<string, unknown> {
  const invPol = livePrInventoryPolicy()!;
  const prs: InventoryPr[] = Array.from({ length: 800 }, (_, i) => ({
    pr: i + 1,
    draft: i < 500,
    headAt: { at: NOW - 30 * HOUR_MS, source: 'commit' },
    createdAt: NOW - 48 * HOUR_MS,
    redSteps: [],
    sameHeadRed: false,
    reviewFail: false,
  }));
  const inv = prInventory(prs, invPol, NOW);
  const rawCouncil = parse(readFileSync(join(REPO, 'graphs/policies/pipeline-council.yaml'), 'utf8'));
  const { policy: parsed } = parseCouncilPolicy(rawCouncil);
  const councilPol = resolveWants(parsed!, k => (k === 'open_pr_inventory' ? { at_most: 150 } : null));
  const sig = councilPol.signals.find(s => s.id === 'open_pr_inventory')!;
  const activeSig = repairOn ? sig : { ...sig, all: [{ ...sig.all[0]!, red: { want: 'open_pr_inventory', wantResolved: null } }] };
  const readings = {
    situation: {
      ok: true,
      value: {
        at: new Date(NOW - 5 * MIN_MS).toISOString(),
        openPrInventory: inv.open_pr_inventory,
        prAgeP90H: inv.pr_age_p90_h,
        draftStale24h: inv.draft_stale_24h,
        redFailUntouched4h: inv.red_fail_untouched_4h,
      },
    },
  };
  const verdicts = councilPol.signals.map(s => evalSignal(s.id === 'open_pr_inventory' ? activeSig : s, readings, NOW));
  const table = foldTable(councilPol, verdicts, { 'PR 재고': 'TC' });
  const front = frontRed(table);
  const out = { open: inv.open_pr_inventory, draftStale: inv.draft_stale_24h, frontStage: front?.id ?? null, frontOwner: front?.owner ?? null };
  if (inv.open_pr_inventory !== 800 || inv.draft_stale_24h !== 500) failures.push(`E1: expected 800 open / 500 stale drafts, got ${JSON.stringify(out)}`);
  if (front?.id !== 'inventory' || front.owner !== 'TC') failures.push(`E1: expected inventory red owned by TC, got ${JSON.stringify(out)}`);
  return out;
}

function checkE2(failures: string[], repairOn: boolean): Record<string, unknown> {
  const basePol = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
  const pol: PrTriagePolicy = repairOn ? { ...basePol, perRun: { ...basePol.perRun, ready: 300, pregate: 300 } }
    : (({ harvest: _off, ...rest }) => ({ ...rest, perRun: { ...rest.perRun, ready: 300, pregate: 300 } }))(basePol);
  const keepLabel = basePol.harvest!.agentKeepLabels[0]!;
  const agentPrefix = basePol.harvest!.agentBranchPrefixes[0]!;
  const green = basePol.greenStatuses[0]!;
  const prs: TriagePr[] = [
    ...Array.from({ length: 280 }, (_, i): TriagePr => ({
      pr: 20_000 + i, head: sha(20_000 + i), base: basePol.readyBase, draft: true,
      title: `feat(sim): fleet draft ${i}`, labels: [keepLabel],
      headAt: { at: NOW - (basePol.harvest!.idleHours + 5) * HOUR_MS, source: 'commit' },
      held: false, green: i < 140 ? green : null, olderReceipt: false, redSteps: [], landRefusals: [],
      cell: { id: `CELL-E2-${i}`, status: 'yellow' }, headRef: `${agentPrefix}e2-${i}`,
      body: 'done-when lines', files: [`src/kit/e2-${i}/index.test.ts`],
    })),
    {
      pr: 29_999, head: sha(29_999), base: basePol.readyBase, draft: true,
      title: 'chore: person keep draft', labels: [keepLabel],
      headAt: { at: NOW - 48 * HOUR_MS, source: 'commit' },
      held: false, green, olderReceipt: false, redSteps: [], landRefusals: [],
      cell: { id: 'CELL-E2-PERSON', status: 'yellow' }, headRef: 'person/keep-me',
      body: '', files: ['src/person.test.ts'],
    },
  ];
  const rows = triageRows(prs, pol, NOW);
  const readied: number[] = [];
  const pregated: number[] = [];
  const fx: TriageEffects = {
    ready: pr => { readied.push(pr); return { ok: true }; },
    close: () => ({ ok: true }),
    launchPregate: pr => { pregated.push(pr); return { ok: true }; },
    alive: () => false,
    incidents: () => null,
  };
  applyTriage(rows, pol, fx, {}, new Date(NOW));
  const personCls = rows.find(r => r.pr === 29_999)?.cls;
  const out = { readied: readied.length, pregated: pregated.length, personCls };
  if (readied.length !== 140 || pregated.length !== 140 || personCls !== 'keep') {
    failures.push(`E2: expected 140 readied, 140 pregated, person keep, got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE3(root: string, failures: string[], repairOn: boolean): Record<string, unknown> {
  const dir = mkdtempSync(join(root, 'e3-'));
  const landDir = join(dir, 'land-graph');
  mkdirSync(landDir, { recursive: true });
  mkdirSync(join(dir, 'loop-agents/fed-auditor/catch'), { recursive: true });
  writeFileSync(join(landDir, 'pr-triage.json'), JSON.stringify({
    at: new Date(NOW - 5 * MIN_MS).toISOString(), phase: 'count', unanswered: 400, short_in_a_row: 12,
    kpi: { open_prs: 500, green_draft_prs: 0, inactive_prs: 0, breaches: [] }, jobs: {},
  }));
  writeFileSync(join(landDir, 'pr-triage.jsonl'),
    JSON.stringify({ at: new Date(NOW - 4 * HOUR_MS).toISOString(), pr: 1, head: sha(1), cls: 'queue', state: 'readied', why: 'old' }) + '\n');
  const hits: string[] = [];
  const params: Record<string, number> = {
    period_min: 5, periods: 3, tail_bytes: 1_000_000, triage_silent_min: 120, triage_short_runs: 2,
    open_prs_decrease_per_h: 0, idle_2h_prs: 1000, new_untriaged_prs: 1000, growth: 1000,
    loop_windows_folded_30m: 500, canary_pass_ratio: 0,
  };
  if (repairOn) {
    observeAxes(dir, NOW, { count: 500, prs: [{ number: 1, headRefOid: sha(1), updatedAt: new Date(NOW - 4 * HOUR_MS).toISOString() }] },
      0, k => params[k] ?? 0, line => hits.push(line), []);
  }
  const basePol = parseStewardPolicy(readFileSync(prStewardPolicyPath(), 'utf8'));
  const stewardPol: StewardPolicy = repairOn ? basePol : { ...basePol, enabled: false };
  const triagePol = livePrTriagePolicy()!;
  const mails: string[] = [];
  const prs: TriagePr[] = [
    {
      pr: 301, head: sha(301), base: 'main', draft: true, title: 'ready draft', labels: [],
      headAt: { at: NOW - 5 * HOUR_MS, source: 'commit' }, held: false, green: triagePol.greenStatuses[0]!,
      olderReceipt: false, redSteps: [], landRefusals: [], cell: { id: 'CELL-301', status: 'yellow' },
      headRef: 'fleet/implement-301',
    },
    {
      pr: 302, head: sha(302), base: 'main', draft: false, title: 'red open cell', labels: [],
      headAt: { at: NOW - 6 * HOUR_MS, source: 'commit' }, held: false, green: null,
      olderReceipt: false, redSteps: ['focused'], sameHeadRed: true, landRefusals: [],
      cell: { id: 'CELL-302', status: 'todo' }, headRef: 'fleet/implement-302',
    },
  ];
  const tickRes = runStewardTick({
    stateRoot: dir, prs, policy: stewardPol, triage: triagePol, now: new Date(NOW),
    effects: { ready: () => ({ ok: true }), close: () => ({ ok: true }), post: (_to, body) => { mails.push(body); } },
  });
  const obs = observeSteward({ stateRoot: dir, home: join(dir, 'home'), nowMs: NOW, windowMs: HOUR_MS });
  const stallAlerts = hits.filter(h => h === 'PR triage does not finish').length;
  const out = { stallAlerts, acts: tickRes.acts.length, mails: mails.length, lastRun: obs.lastRun?.acts ?? null };
  if (stallAlerts !== 1 || tickRes.acts.length !== 2 || mails.length !== 1) {
    failures.push(`E3: expected 1 stall alert, 2 steward acts, 1 DSP mail, got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE4(root: string, failures: string[], repairOn: boolean): Record<string, unknown> {
  const dir = mkdtempSync(join(root, 'e4-'));
  const reviewDir = join(dir, 'review-results');
  mkdirSync(reviewDir, { recursive: true });
  const store = liveDeskStore(dir);
  const kinds = loadJobKinds();
  const steward = liveStewardDeskSubmit(dir);
  const refused: number[] = [];
  const admitted: number[] = [];

  for (let i = 1; i <= 14; i++) {
    const h = sha(400 + i);
    writeFileSync(join(reviewDir, `second-${400 + i}-${h.slice(0, 12)}.json`), JSON.stringify({
      pr: 400 + i, headCommit: h, reviewer: 'second', reviewed: true,
      at: new Date(NOW - 5 * HOUR_MS).toISOString(), verdict: 'fail', mustFix: ['core defect'],
    }));
    try {
      if (repairOn) {
        steward({ pr: 400 + i, head: h, by: 'BRD' });
      } else {
        submit(store, kinds, { kind: 'pregate-light', by: 'BRD', params: { pr: String(400 + i), head: h } }, NOW);
      }
      admitted.push(400 + i);
    } catch {
      refused.push(400 + i);
    }
  }

  const envPr = 499;
  const envHead = sha(envPr);
  writeFileSync(join(reviewDir, `second-${envPr}-${envHead.slice(0, 12)}.json`), JSON.stringify({
    pr: envPr, headCommit: envHead, reviewer: 'second', reviewed: true,
    at: new Date(NOW - 5 * HOUR_MS).toISOString(), verdict: 'pass', mustFix: [],
  }));
  steward({ pr: envPr, head: envHead, by: 'BRD' });
  admitted.push(envPr);

  const rrPol = parseReviewRoundsPolicy(readFileSync(REVIEW_ROUNDS_POLICY_FILE, 'utf8'));
  const coreFacts: CourseFacts = {
    core: ['core defect remains even after head push'],
    splitSuggested: false,
    merge: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', state: 'OPEN' },
    cells: [{ id: 'CELL-401', status: 'yellow', predecessors: [] }],
  };
  const envFacts: CourseFacts = {
    ...coreFacts,
    core: ['flaky runner timeout on the CI host'],
  };
  const coreCourse = repairOn ? decideCourse(coreFacts, rrPol).course : 're-pregate';
  const envCourse = decideCourse(envFacts, rrPol).course;
  const out = { refused: refused.length, admitted, coreCourse, envCourse };
  if (refused.length !== 14 || JSON.stringify(admitted) !== JSON.stringify([499]) || coreCourse !== 'fleet-repair' || envCourse !== 're-pregate') {
    failures.push(`E4: expected 14 refused, [499] admitted, fleet-repair/re-pregate, got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE5(root: string, failures: string[], repairOn: boolean): Record<string, unknown> {
  const dir = mkdtempSync(join(root, 'e5-'));
  const rawKinds = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
  const kinds: JobKinds = repairOn ? rawKinds : (() => {
    const m = new Map(rawKinds.kinds);
    const { cancelStaleHead: _off, ...rest } = m.get('pregate-light')!;
    m.set('pregate-light', rest);
    return { ...rawKinds, kinds: m };
  })();
  const store: DeskStore = fileDeskStore(dir, () => NOW);
  const oldKeys: string[] = [];
  for (let i = 1; i <= 16; i++) {
    oldKeys.push(submit(store, kinds, { kind: 'pregate-light', by: 'land-graph', params: { pr: String(500 + i), head: sha(500 + i, 'a') } }, NOW - 20 * MIN_MS).job.key);
  }
  const killed: number[] = [];
  let nextPid = 5000;
  dispatchOnce(store, kinds, {
    nowMs: NOW - 15 * MIN_MS, runnerHost: hostname(), alive: () => true, kill: pid => killed.push(pid),
    launch: () => nextPid++, room: lane => (lane === 'pregate' ? [{ host: hostname(), free: 16 }] : []),
  });
  const newHeads: PrHeadFacts = {
    fetchedAtMs: NOW - 5 * MIN_MS,
    heads: new Map(Array.from({ length: 16 }, (_, i) => [501 + i, sha(501 + i, 'b')])),
  };
  const r2 = dispatchOnce(store, kinds, {
    nowMs: NOW, runnerHost: hostname(), alive: () => true, kill: pid => killed.push(pid),
    launch: () => nextPid++, room: lane => (lane === 'pregate' ? [{ host: hostname(), free: 0 }] : []),
    prHeads: () => newHeads,
  });
  const cancelledCount = oldKeys.filter(k => store.read(k)?.status === 'cancelled').length;
  const out = { cancelledCount, killed: killed.length, staleReported: r2.staleCancelled?.length ?? 0 };
  if (cancelledCount !== 16 || killed.length !== 4 || (r2.staleCancelled?.length ?? 0) !== 16) {
    failures.push(`E5: expected 16 old-head jobs cancelled and 4 running signalled, got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE6(root: string, failures: string[], repairOn: boolean): Record<string, unknown> {
  const dir = mkdtempSync(join(root, 'e6-'));
  const yaml = readFileSync(ghGovernorPolicyPath(), 'utf8');
  const pol = parseGhGovernorPolicy(yaml.replace(/^    pr-triage: \d+$/m, repairOn ? '    pr-triage: 2' : ''));
  let calls = 0;
  const snaps = [0, 1, 2, 3].map(step => {
    const deps = { stateRoot: dir, policy: pol, now: () => NOW + step * pol.snapshot.ttlSec * 1000, seat: 'SIM', actor: `graph:pr-triage/run-${step}` };
    return readOpenPrSnapshot({ slug: 'sim/demo' }, {
      ...deps,
      sleep: () => { throw new Error('unexpected lock wait'); },
      run(args) {
        const res = governGhRun(deps, args, () => {
          calls += 1;
          return { status: 0, stdout: Buffer.from(JSON.stringify([{ number: 600 + step, state: 'OPEN', headRefOid: sha(600 + step), files: [] }])), stderr: Buffer.alloc(0) };
        });
        return { ...res, ok: res.status === 0, exitCode: res.status ?? 1 };
      },
    });
  });
  const refused = readLedgerWindow(dir, NOW - 1000, NOW + HOUR_MS).filter(r => r.event === 'gh-budget-refused').length;
  const sources = snaps.map(s => s.source);
  const out = { calls, refused, sources };
  if (calls !== 2 || refused !== 2 || sources[2] !== 'stale' || sources[3] !== 'stale') {
    failures.push(`E6: expected 2 calls, 2 refused, stale snapshot fallback, got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE7(failures: string[], repairOn: boolean): Record<string, unknown> {
  const policy = loadReadinessPolicy();
  const epoch = Math.floor(Date.now() / 1000);
  const healthyProbe = {
    os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0', tailnet: 'ok',
    repo: '/home/sim/repo', modules: '/home/sim/repo', native: 'ok', work_tree: 'true', origin_url: 'https://example.invalid/r.git',
    eln_version: '0.4.31', git_name: 'Sim', git_email: 'sim@example.invalid',
    disk_free_kb: '209715200', mem_total_kb: '33554432', root_free_kb: '209715200',
    tailnet_name: 'ok', data_disk: 'ok', gate_runtime: 'ok', gate_mirror: 'ok',
    gate_mirror_main: sha(1), gate_mirror_main_epoch: String(epoch), gate_mirror_now: String(epoch),
    pty_spawn: 'ok', brain_auth: 'ok', remote_peer: 'ok', epoch: String(epoch), head_epoch: String(epoch),
  };
  const role = { hqVersion: '0.4.31', maxPatchLag: 0, mirrorMaxMainAgeS: 3600 };
  const probeHealthy = judgeReadiness(healthyProbe, policy, 0, epoch, role);
  const probeBroken = judgeReadiness({ ...healthyProbe, node: '', repo: '', modules: '', native: 'skip', work_tree: 'false' }, policy, 0, epoch, role);
  const nowIso = new Date().toISOString();
  const healthyReadiness: ReadinessRow = {
    verdict: probeHealthy.verdict, failed: probeHealthy.failed,
    passed: [...new Set([...probeHealthy.passed, 'gate_mirror', 'pty_spawn', 'gate_role'])],
    kind: 'permanent', at: nowIso, reason: 'ok', hqGeneration: 1,
  };
  const brokenReadiness: ReadinessRow = repairOn
    ? { verdict: probeBroken.verdict, failed: probeBroken.failed, passed: probeBroken.passed, kind: 'permanent', at: nowIso, reason: 'missing node' }
    : healthyReadiness;
  const reasons: string[] = [];
  const pregateHosts = hostsFor('pregate', {
    facts: world([
      spotFact('spot-broken', { readiness: brokenReadiness, capability: healMeasurements(brokenReadiness, undefined) }),
      spotFact('spot-healthy', { readiness: healthyReadiness, capability: healMeasurements(healthyReadiness, undefined) }),
    ]),
    capacity: null,
    probe: roomy,
    onIneligible: x => reasons.push(`${x.host}:${x.why}`),
  });
  const out = { brokenVerdict: probeBroken.verdict, failed: probeBroken.failed, pregateHosts, reasons };
  if (probeBroken.verdict !== 'not-ready' || JSON.stringify(pregateHosts) !== JSON.stringify(['spot-healthy'])) {
    failures.push(`E7: expected spot-broken excluded and spot-healthy selected, got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE8(failures: string[], repairOn: boolean): Record<string, unknown> {
  const pol = parseStewardPolicy(readFileSync(prStewardPolicyPath(), 'utf8'));
  const triage = livePrTriagePolicy()!;
  const openCellPr: TriagePr = {
    pr: 801, head: sha(801), base: 'main', draft: true, title: 'open cell old PR', labels: [],
    headAt: { at: NOW - 96 * HOUR_MS, source: 'commit' }, held: false, green: null, olderReceipt: false,
    redSteps: ['focused'], sameHeadRed: true, landRefusals: [],
    cell: { id: 'CELL-OPEN-801', status: repairOn ? 'todo' : triage.closeCellStatuses[0]! },
    headRef: 'fleet/implement-801',
  };
  const rows = planStewardTick([openCellPr], pol, triage, NOW);
  const act = rows[0]?.act;
  const out = { act, why: rows[0]?.why };
  if (act !== 'repair') {
    failures.push(`E8: expected open-cell 96h PR to go to repair (never close), got ${JSON.stringify(out)}`);
  }
  return out;
}

function checkE9(failures: string[], repairOn: boolean): Record<string, unknown> {
  const basePol = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
  const pol: PrTriagePolicy = repairOn ? basePol : (({ harvest: _off, ...rest }) => rest)(basePol);
  const keepLabel = basePol.harvest!.agentKeepLabels[0]!;
  const prefix = basePol.harvest!.agentBranchPrefixes[0]!;
  const green = basePol.greenStatuses[0]!;
  const makePr = (n: number, opts: Partial<TriagePr> = {}): TriagePr => ({
    pr: n, head: sha(n), base: basePol.readyBase, draft: true, title: `feat(sim): draft ${n}`,
    labels: [keepLabel], headAt: { at: NOW - (basePol.harvest!.idleHours + 2) * HOUR_MS, source: 'commit' },
    held: false, green: null, olderReceipt: false, redSteps: [], landRefusals: [],
    cell: { id: `CELL-E9-${n}`, status: 'yellow' }, headRef: `${prefix}e9-${n}`,
    body: 'done-when lines', files: [`src/kit/e9-${n}/index.test.ts`], ...opts,
  });
  const pass1 = triageRows([makePr(901), makePr(902), makePr(903)], pol, NOW);
  const pregated1 = pass1.filter(r => r.cls === 'pregate').map(r => r.pr);
  const pass2 = triageRows([makePr(901, { green }), makePr(902, { green }), makePr(903, { green })], pol, NOW);
  const readied2 = pass2.filter(r => r.cls === 'ready').map(r => r.pr);
  const prs3 = [
    makePr(901, { draft: false, labels: [], green }),
    makePr(902, { draft: false, labels: [], green }),
    makePr(903, { draft: false, labels: [], head: sha(903, 'b'), olderReceipt: true, green: null }),
  ];
  const pass3 = triageRows(prs3, pol, NOW, triageIndex(prs3, pol));
  const rePregate3 = pass3.filter(r => r.cls === 'pregate' || r.cls === 'incident').map(r => r.pr);
  const out = { pregated1, readied2, rePregate3 };
  if (JSON.stringify(pregated1) !== '[901,902,903]' || JSON.stringify(readied2) !== '[901,902,903]' || rePregate3.length !== 1 || rePregate3[0] !== 903) {
    failures.push(`E9: expected initial pregate [901,902,903] -> ready [901,902,903] -> only 903 re-checked, got ${JSON.stringify(out)}`);
  }
  return out;
}

export async function runPrInventoryEvents(
  root: string,
  config: InventoryEventsConfig = {},
): Promise<{ ok: boolean; results: Record<string, unknown>; failures: string[] }> {
  const active = new Set<InventoryEventId>(config.events ?? ALL_INVENTORY_EVENTS);
  const off = new Set<InventoryEventId>(config.repairOff ?? []);
  const failures: string[] = [];
  const results: Record<string, unknown> = {};
  const runRoot = mkdtempSync(join(root, 'inv-events-'));
  try {
    if (active.has('E1')) results.E1 = checkE1(failures, !off.has('E1'));
    if (active.has('E2')) results.E2 = checkE2(failures, !off.has('E2'));
    if (active.has('E3')) results.E3 = checkE3(runRoot, failures, !off.has('E3'));
    if (active.has('E4')) results.E4 = checkE4(runRoot, failures, !off.has('E4'));
    if (active.has('E5')) results.E5 = checkE5(runRoot, failures, !off.has('E5'));
    if (active.has('E6')) results.E6 = checkE6(runRoot, failures, !off.has('E6'));
    if (active.has('E7')) results.E7 = checkE7(failures, !off.has('E7'));
    if (active.has('E8')) results.E8 = checkE8(failures, !off.has('E8'));
    if (active.has('E9')) results.E9 = checkE9(failures, !off.has('E9'));
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
  }
  return { ok: failures.length === 0, results, failures };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SIM-PR-INVENTORY-EVENTS-PROOF',
    title: 'Synthetic PR inventory events E1-E9 against real organs (RED when repair off)',
    async run(ctx) {
      const res = await runPrInventoryEvents(ctx.universeRoot);
      ctx.recorder.event('pr-inventory-events', res.results);
      ctx.recorder.event('simkit.metric', {
        tasks: ALL_INVENTORY_EVENTS.length,
        completed: ALL_INVENTORY_EVENTS.length - res.failures.length,
        hints: 0,
        calls: 0,
      });
      if (!res.ok) return simWorldFailure(res.failures.join(' | '), res.failures[0]);
      return { ok: true };
    },
  },
];
