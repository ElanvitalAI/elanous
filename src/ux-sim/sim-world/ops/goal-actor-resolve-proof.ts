// ACTOR-RESOLVE-1 — proof scene driving only landed entry points in ctx.universeRoot, recording product gaps without touching product code.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  appendGenesisRequest,
  genesisRequestRow,
  loadActorResolvePolicy,
  loadElanCaps,
  resolveActor,
  type Vital,
} from '../../../kit/actor-resolve/index.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import {
  ELAN_MEMORY_WRITE_HOOK_ID,
  afterOutcomeWriteHook,
  type NonCompliantElanReport,
} from '../../../kit/elan-memory/index.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import type { AgentCard } from '../../../loop-agent/card.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const writeFakeAgent = (
  agentsRoot: string,
  id: string,
  opts: { compliant: boolean },
): string => {
  const dir = join(agentsRoot, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'soul.md'), `# ${id.toUpperCase()}\n`);
  writeFileSync(join(dir, 'knowhow.md'), '# Knowhow\n- check freshness before acting.\n');
  const capsBlock = opts.compliant
    ? `capabilities:
  - verbs: [rx, prescribe]
    domains: [ops]
    doors: [rx.open]
    kpis: [open_faults]
`
    : '';
  const v2Block = opts.compliant
    ? `v2:
  memory:
    write_hook: ${ELAN_MEMORY_WRITE_HOOK_ID}
`
    : '';
  writeFileSync(
    join(dir, 'agent.yaml'),
    `apiVersion: elanous/loop-agent@3
manifest:
  name: ${id}
  version: 0.1.0
  requires:
    executor: loop-agent@3
    kits: [${opts.compliant ? 'kpi, elan-memory' : 'kpi'}]
    node_kinds: [loop-agent.observe, loop-agent.act, loop-agent.learn, loop-agent.judge, loop-agent.finish, gate]
    facts: []
  provides:
    agent: ${id}
    kpis: [open_faults]
identity:
  id: ${id}
  address: ${id.toUpperCase()}
  soul: soul.md
soul:
  purpose: keep actor freshness and compliance honest
  values: [facts first]
  do_not: [never guess]
  voice: short
  serves: [OP]
supervisor:
  duty: landing
${capsBlock}policies:
  faults_max: 0
  max_per_tick: 2
  cooldown_min: 0
  escalate_after_min: 60
  heartbeat_every_min: 2
kpis:
  - name: open_faults
    at_most: $policies.faults_max
wake:
  trigger:
    condition:
      predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] }
body:
  entry_node: observe
  terminal_nodes: [done]
  nodes:
    - { node_id: observe, kind: loop-agent.observe }
    - { node_id: act, kind: loop-agent.act }
    - { node_id: learn, kind: loop-agent.learn }
    - { node_id: judge, kind: loop-agent.judge }
    - { node_id: finish, kind: loop-agent.finish }
    - { node_id: done, kind: gate }
  edges:
    - { from: observe, map: { ok: act, breach: act, unknown: act, off: finish, error: finish } }
    - { from: act, map: { ok: learn } }
    - { from: learn, map: { ok: judge } }
    - { from: judge, map: { ok: finish } }
    - { from: finish, map: { ok: done } }
${v2Block}`,
  );
  return dir;
};

const makeCard = (id: string, hasV2: boolean): AgentCard => ({
  id,
  address: id.toUpperCase(),
  supervisor: 'OP',
  name: id,
  role: 'freshness proof',
  temperament: 'calm',
  values: ['facts first'],
  subject: 'actors',
  goal: 'verify actor freshness',
  kpi: { name: 'open_faults', target: 0, dir: 'at_most', unit: 'items' },
  doneWhen: ['open_faults <= 0'],
  rights: { actions: [], neverAuto: [], maxPerTick: 1, cooldownMin: 0 },
  wake: { events: ['sim-tick'], maxWaitMin: 10 },
  heartbeatEveryMin: 2,
  voice: { perHourMax: 0, role: 'coordinator', model: null, timeoutS: 0 },
  escalateAfterMin: 60,
  soulText: `${id} soul`,
  focus: '',
  startLevel: 'live',
  ...(hasV2 ? { v2: { memory: { writeHook: ELAN_MEMORY_WRITE_HOOK_ID } } } : {}),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ACTOR-RESOLVE-PROOF',
  title: 'Real actor freshness resolution and ELAN-V2 conformity preserve non-compliant elan execution',
  async run(ctx) {
    const root = join(ctx.universeRoot, `actor-resolve-${ctx.engine}-s${ctx.seed}`);
    const agentsRoot = join(root, 'agents');
    const stateRoot = join(root, 'state');
    const triggersDir = join(REPO, 'graphs/triggers');
    mkdirSync(agentsRoot, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });

    // 1. Fake agent dirs: compliant deputy/captain + non-compliant legacy elan (no capabilities, no v2 block).
    const deputyDir = writeFakeAgent(agentsRoot, 'deputy', { compliant: true });
    const captainDir = writeFakeAgent(agentsRoot, 'captain', { compliant: true });
    const legacyDir = writeFakeAgent(agentsRoot, 'legacy-elan', { compliant: false });

    const deputyLint = lintAgentDir(deputyDir, { triggersDir });
    const captainLint = lintAgentDir(captainDir, { triggersDir });
    const legacyLint = lintAgentDir(legacyDir, { triggersDir });
    const capsResult = loadElanCaps(agentsRoot);

    // 2. Freshness resolution before prescription assignment + all-down genesis pheromone.
    const actorPolicy = loadActorResolvePolicy();
    const query = {
      role: 'prescribe-owner',
      goal: 'assign fresh actor before prescription',
      kpis: ['open_faults'],
      verbs: ['rx'],
      domains: ['ops'],
      doors: ['rx.open'],
    };
    const vitalsStaleDeputy = (addr: string): Vital => (
      addr === 'DEPUTY' ? { health: 'stale', load: 0.2 } : { health: 'ok', load: 0.2 }
    );
    const freshFirst = resolveActor(query, capsResult.elans, vitalsStaleDeputy, actorPolicy);

    const vitalsDownDeputy = (addr: string): Vital => (
      addr === 'DEPUTY' ? { health: 'down', load: 0.1 } : { health: 'ok', load: 0.2 }
    );
    const downExcluded = resolveActor(query, capsResult.elans, vitalsDownDeputy, actorPolicy);

    const allDown = resolveActor(query, capsResult.elans, () => ({ health: 'down', load: null }), actorPolicy);
    const t0 = new Date(Date.UTC(2026, 11, 9, 12, ctx.seed, 0));
    const gapRow = genesisRequestRow(allDown, t0, actorPolicy);
    const gapFirstWrite = appendGenesisRequest(stateRoot, gapRow, actorPolicy);
    const gapSecondWrite = appendGenesisRequest(stateRoot, gapRow, actorPolicy);

    // 3. Same-tick stale-actor succession along deputy -> captain -> OP -> DIRECTOR via kit/elan-ledger.
    const ledgerPolicy = loadElanLedgerPolicy();
    const rxFile = join(stateRoot, 'rx.jsonl');
    const dueMs = actorPolicy.health.ok > 0 ? 60_000 : 60_000;
    const due0 = new Date(t0.getTime() + dueMs);
    appendRx(rxFile, [rxRow({
      id: `rx-s${ctx.seed}`,
      elan: 'director-supervisor',
      kpi: 'open_faults',
      symptom: 'stale actor replacement test',
      actor: 'DEPUTY',
      door: 'rx.open',
      due: due0.toISOString(),
      verify: 'open_faults <= 0',
      succession: ['CAPTAIN', 'OP', 'DIRECTOR'],
    }, t0, ledgerPolicy)]);

    const unresolvedRead = () => 1;
    const stepBeforeDue = sweepRxFile(rxFile, t0, unresolvedRead, ledgerPolicy);
    const t1 = new Date(due0.getTime() + 1_000);
    const stepToCaptain = sweepRxFile(rxFile, t1, unresolvedRead, ledgerPolicy);
    const t2 = new Date(t1.getTime() + ledgerPolicy.rx.handoffDueMin * 60_000 + 1_000);
    const stepToOp = sweepRxFile(rxFile, t2, unresolvedRead, ledgerPolicy);
    const t3 = new Date(t2.getTime() + ledgerPolicy.rx.handoffDueMin * 60_000 + 1_000);
    const stepToDirector = sweepRxFile(rxFile, t3, unresolvedRead, ledgerPolicy);
    const t4 = new Date(t3.getTime() + ledgerPolicy.rx.handoffDueMin * 60_000 + 1_000);
    const stepEscalated = sweepRxFile(rxFile, t4, unresolvedRead, ledgerPolicy);
    const finalRx = readRx(rxFile).find(r => r.id === `rx-s${ctx.seed}`);

    // 4. ELAN-V2 conformity chaos monkey + 1 compliant + 1 non-compliant elan running without crash.
    const conformityDrill = await runDrill(loadChaosCatalog(), 'conformity.elan-without-brain', {
      universe: 'sim',
      root: join(root, 'chaos'),
      now: t0,
    });

    const reports: NonCompliantElanReport[] = [];
    const deputyMem = fileAgentMemory(stateRoot, 'deputy', 'OP');
    const compliantHook = afterOutcomeWriteHook({
      agentId: 'deputy',
      address: 'DEPUTY',
      supervisor: 'OP',
      memory: deputyMem,
      hasV2Block: deputyLint.compiled?.v2 !== undefined,
      writeHook: deputyLint.compiled?.v2?.memory.writeHook ?? null,
      events: [{ incidentKey: 'actor-freshness', action: 'replace', target: 'CAPTAIN', closed: true, outcome: 'healed', at: t1.toISOString(), mttrMin: 1 }],
      now: t1,
      onNonCompliant: r => reports.push(r),
    });

    const legacyMem = fileAgentMemory(stateRoot, 'legacy-elan', 'OP');
    const legacyCard = makeCard('legacy-elan', Boolean(legacyLint.compiled?.v2));
    const legacyBody: AgentBody = {
      observe: () => ({ kpi: 0, subjects: [], facts: ['legacy-running'] }),
      plan: () => [],
      actions: {},
    };
    const legacyPorts: AgentPorts = { memory: legacyMem, post: () => 1, beat: () => {}, llm: null };
    const legacyTick = await supervisorTick(legacyCard, legacyBody, legacyPorts, t1);
    const nonCompliantHook = afterOutcomeWriteHook({
      agentId: 'legacy-elan',
      address: 'LEGACY-ELAN',
      supervisor: 'OP',
      memory: legacyMem,
      hasV2Block: Boolean(legacyLint.compiled?.v2),
      writeHook: legacyLint.compiled?.v2?.memory.writeHook ?? null,
      events: [{ incidentKey: 'actor-freshness', action: 'noop', target: 'LEGACY-ELAN', closed: true, outcome: 'acted', at: t1.toISOString() }],
      now: t1,
      onNonCompliant: r => reports.push(r),
    });

    // Report landed product gaps faithfully without changing product code.
    const productGaps = [
      conformityDrill.verdict === 'FAIL' ? `conformity.elan-without-brain:${conformityDrill.reason ?? 'unknown'}` : null,
      'actor-resolve:caller-supplies-vital-succession-runs-in-kit-elan-ledger',
    ].filter((g): g is string => Boolean(g));
    ctx.recorder.event('actor-resolve.product-gaps', { gaps: productGaps, conformityDrill });

    const observed = {
      deputyErrors: deputyLint.errors.length,
      captainErrors: captainLint.errors.length,
      legacyErrors: legacyLint.errors.length,
      capElans: capsResult.elans.map(e => e.address).sort(),
      capUndeclared: capsResult.undeclared,
      freshTop: freshFirst.candidates[0]?.address ?? null,
      downExcluded: downExcluded.excluded,
      allDownGap: allDown.gap?.reason ?? null,
      gapWrites: [gapFirstWrite, gapSecondWrite],
      successionActors: [
        stepBeforeDue.length,
        stepToCaptain[0]?.row.actor ?? null,
        stepToOp[0]?.row.actor ?? null,
        stepToDirector[0]?.row.actor ?? null,
        stepEscalated[0]?.to ?? null,
        finalRx?.status ?? null,
      ],
      compliantStatus: compliantHook.status,
      compliantWrote: compliantHook.wrote,
      nonCompliantStatus: nonCompliantHook.status,
      nonCompliantReports: reports.map(r => [r.address, r.reason]),
      legacyTickKpi: legacyTick.report.kpi,
      conformityVerdict: conformityDrill.verdict,
      conformityReason: conformityDrill.reason ?? null,
    };
    ctx.recorder.event('actor-resolve.proof', observed);

    const ok = observed.deputyErrors === 0
      && observed.captainErrors === 0
      && observed.legacyErrors === 0
      && capsResult.errors.length === 0
      && observed.capElans.join(',') === 'CAPTAIN,DEPUTY'
      && observed.capUndeclared.includes('LEGACY-ELAN')
      && observed.freshTop === 'CAPTAIN'
      && observed.downExcluded.includes('DEPUTY')
      && observed.allDownGap === 'all-down'
      && gapFirstWrite === true && gapSecondWrite === false
      && observed.successionActors.join(',') === '0,CAPTAIN,OP,DIRECTOR,escalated,escalated'
      && observed.compliantStatus === 'recorded'
      && observed.compliantWrote === 1
      && observed.nonCompliantStatus === 'non-compliant-reported'
      && reports.length === 1 && reports[0]?.address === 'LEGACY-ELAN' && reports[0]?.reason === 'missing-v2-block'
      && observed.legacyTickKpi === 0
      && conformityDrill.verdict === 'FAIL' && conformityDrill.reason === 'no-healer-door';

    return ok
      ? { ok: true }
      : { ok: false, reason: 'actor-resolve / conformity assertions failed', diff: JSON.stringify(observed) };
  },
}];
