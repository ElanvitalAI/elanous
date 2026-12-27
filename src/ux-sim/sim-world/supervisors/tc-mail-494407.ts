import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
// Replay the filed request and the persisted old WATCH episode; only external devices are faked.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { appendRepairRow, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { wantLookup } from '../../../kit/pipeline-council/node.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494407', title: 'Inventory watch reroutes the failed refill',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.UTC(2026, 11, 23), file = join(root, 'loop-agents/fed-auditor/catch/heal.json');
    const body = 'Change repair strategy for watch:PR inventory below target:open-prs; RECOVERY did not restore the signal. {"open_prs":897,"open_prs_decrease_per_h":-19.799017968708753,"idle_2h_prs":755,"new_untriaged_prs":881,"placed_per_30m":55,"outcome_fail_ratio_1h":0.0273972602739726,"done_1h":71,"failed_1h":2,"canary_pass_ratio":0.3333333333333333,"stale_owned_cells":783,"loop_windows_folded_30m":103,"canary_decided_open":1}';
    let unread = true; let replies = 0; const filed: string[] = [];
    const port: OrganMailPort = { unread: () => unread ? [{ id: 494407, from: 'FED-AUDITOR', kind: 'request', intent: 'request', body }] : [],
      ack: () => { unread = false; }, reply: () => { replies++; }, fileGoal: (cell) => { filed.push(cell); return cell; } };
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc) return simWorldFailure('TC organ missing');
    intakeOrganMail(tc, 'tc-super-agent', root, new Date(start), port);
    intakeOrganMail(tc, 'tc-super-agent', root, new Date(start), port);
    const mailRows = readRx(prescriptionsPath(root, tc.id)).filter(r => r.id === 'tc:mail#494407');
    if (!unread || replies || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return simWorldFailure(`mail intake: ${JSON.stringify({ unread, replies, filed, mailRows })}`);
    const wakes: Array<{ graph: string; reason: string }> = [];
    const tick = (minutes: number, count: number | null, inventory?: PrInfo[]) => {
      const at = start + minutes * 60000;
      writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(at).toISOString() });
      return catchTick(root, at, { decisions: [], hosts: () => ['a', 'b'], snapshot: count === null ? null : { at, count, prs: inventory ? inventory.map(pr => ({ number: pr.number, headRefOid: pr.head, updatedAt: new Date(at).toISOString() })) : Array.from({ length: count }, (_, i) => ({ number: i + 1, headRefOid: 'a'.repeat(40), updatedAt: new Date(at).toISOString() })) },
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) : '25' }), door: () => ({ rc: 0, out: '' }),
        surgery: { wake: (graph, reason) => { wakes.push({ graph, reason }); return true; }, value: () => 'not asked', repair: cell => cell.id } });
    };
    tick(0, 897);
    const state = readJson<{ episodes: Record<string, { owner: string; recipe: { owner: string; actions: string[] }; status: string }> }>(file);
    const old = state?.episodes['PR inventory below target:open-prs'];
    if (!state || !old) return simWorldFailure('inventory episode missing');
    // Persist the previous release's recipe as the incident left by RECOVERY.
    old.owner = 'TC'; old.recipe = { owner: 'TC', actions: ['wake:fleet-refill', 'owner-repair'] };
    writeJsonAtomic(file, state);
    wakes.length = 0;
    tick(6, 897); tick(6, 897); tick(7, null);
    const episode = readJson<typeof state>(file)?.episodes['PR inventory below target:open-prs'];
    const observed = { filed, unread, wakes, status: episode?.status };
    ctx.recorder.event('reroute', observed);
    if (wakes.map(w => w.graph).join(',') !== 'landing-repair' || episode?.status !== 'open')
      return simWorldFailure(`C1 reroute: expected one landing repair wake and open episode on unknown, observed ${JSON.stringify(observed)}`);
    // The real conductor can place a prepared goal, but placing work is not opening a PR.
    // Keep the GitHub device unchanged until that external operation actually happens.
    const dir = join(root, 'loop-agents/fleet-conductor'); mkdirSync(dir, { recursive: true });
    const goal: GoalRow = { id: 'INVENTORY-REPAIR', version: '0.4.27', kind: 'implement', world: 'ops', priority: 'P0', title: 'Inventory repair', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: new Date(start).toISOString(), triedHosts: [], goal: 'repair inventory' };
    writeJsonAtomic(join(dir, 'ledger.json'), { goals: { [goal.id]: goal }, batches: {}, pregates: {} });
    const launches: string[] = [];
    const ports = { hosts: () => ['sim-host'], batchHost: () => ({ hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 }),
      accountPin: () => ({ account: null, why: 'fixture' }), launch: (_host: string, id: string) => { launches.push(id); return { ok: true, detail: 'accepted' }; } } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, now: new Date(start + 8 * 60000), runId: ctx.scenarioId, policy: loadFleetConductorPolicy(), ports };
    const placement = nodePlace(deps);
    const fresh = tick(8, 897);
    ctx.recorder.event('conductor-placement', { outcome: placement.outcome, launches, measured: fresh.result.numbers.open_prs });
    if (placement.outcome !== 'placed' || launches.length !== 1 || fresh.result.numbers.open_prs !== 897)
      return simWorldFailure(`conductor placement: expected one placement and 897 unchanged PRs, observed ${JSON.stringify({ outcome: placement.outcome, launches, numbers: fresh.result.numbers })}`);
    // If repair has not restored the signal by the next deadline, main's landing train is the second rung.
    tick(12, 897);
    if (wakes.map(w => w.graph).join(',') !== 'landing-repair,land-graph')
      return simWorldFailure(`C1 fallback: expected landing repair then landing train, observed ${JSON.stringify(wakes)}`);
    // Existing repair lane closes only heads whose entire cell has independently landed.
    // The fake repository is changed only through the lane's close device.
    const policy = loadRepairPolicy();
    if (!policy) return simWorldFailure('repair policy unreadable');
    const repo: PrInfo[] = Array.from({ length: 897 }, (_, i) => ({ number: i + 1, head: (i + 1).toString(16).padStart(40, '0'),
      base: 'main', headRef: `sim/pr-${i + 1}`, state: 'OPEN', draft: false,
      title: i < 747 ? `SIM-CELL-${i + 1}` : `Unrelated work ${i + 1}`, author: 'fixture', files: [] }));
    const candidates = repo.slice(0, 747);
    for (const pr of candidates) appendRepairRow(root, { at: new Date(start + 8 * 60000).toISOString(), pr: pr.number, head: pr.head,
      result: 'needs-rebuild', why: 'repair attempts exhausted', synthetic: true });
    const closed: number[] = [];
    const runRepair = () => repairRun({ stateRoot: root, now: new Date(start + 9 * 60000), prs: repo.filter(pr => pr.state === 'OPEN'), policy,
      synthetic: true, incident: null, behind: () => null, repair: () => { throw Error('unexpected repair'); }, post: () => {},
      rebuild: { base: 'main', landed: () => candidates.map((pr, i) => ({ pr: 2000 + i, cells: [pr.title] })),
        knownCells: () => candidates.map(pr => pr.title),
        close: pr => { const row = repo.find(p => p.number === pr.number); if (!row || row.state !== 'OPEN') return false; row.state = 'CLOSED'; closed.push(row.number); return true; },
        launch: async () => { throw Error('unexpected rebuild'); } } });
    const lane = await runRepair(), replay = await runRepair();
    const remaining = repo.filter(pr => pr.state === 'OPEN').length;
    const want = wantLookup()('open_pr_inventory');
    const remainingPrs = repo.filter(pr => pr.state === 'OPEN');
    const triageFile = join(root, 'land-graph/pr-triage.jsonl');
    for (const pr of remainingPrs) appendFileSync(triageFile, JSON.stringify({ at: new Date(start + 10 * 60000).toISOString(), pr: pr.number, head: pr.head, state: 'readied' }) + '\n');
    // A fresh hourly reading must show the actual inventory and the actual sorted heads.
    const measured = tick(60, remaining, remainingPrs);
    const finalEpisode = readJson<typeof state>(file)?.episodes['PR inventory below target:open-prs'];
    const result = { want, remaining, closed: closed.length, actions: lane.rebuildActions.filter(a => a.action === 'closed').length,
      replay: replay.rebuildActions.length, measured: measured.result.numbers.open_prs, active: measured.result.active.includes('PR inventory below target:open-prs'), status: finalEpisode?.status, wakes };
    ctx.recorder.event('inventory-recovered', result);
    if (!want || !('at_most' in want) || want.at_most !== 150 || remaining !== 150 || closed.length !== 747 || result.actions !== 747 || result.replay !== 0 || result.measured !== 150 || result.active || result.status !== 'closed' || wakes.some(w => w.graph === 'fleet-refill' && w.reason.includes('PR inventory below target')))
      return simWorldFailure(`C1 inventory repair: expected 747 evidenced closures, 150 remaining and no repeat, observed ${JSON.stringify(result)}`);
    return { ok: true };
  },
}];
