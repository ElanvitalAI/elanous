// `eln loop guardian tick|status|voice` · `eln res reap [--apply] [--host h]` · `eln res reap register` · `eln res host pick`.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { guardianMemory, guardianOwnInbox, voiceOnce } from '../cli/guardian-cli-voice.js';
export { cards } from '../cli/guardian-cli-voice.js';
export { registerReapCommands } from '../cli/guardian-cli-reap.js';
import { butlerHome } from '../judge-butler/memory.js';
import { GUARDIAN_ID, planGuardian, runGuardian } from './body.js';

const stateRoot = () => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
async function writeGuardianTick(root: string, at: string, report: object): Promise<void> {
  const { compiledFirstKpi, tickKpiLine } = await import('../loop-agent/v3/tick-kpi.js');
  const { readPrescriptionLatency } = await import('../kit/liaison/flow-measures.js');
  const primary = compiledFirstKpi(GUARDIAN_ID);
  if (!primary) throw new Error('Guardian primary KPI is missing');
  const home = butlerHome(root, GUARDIAN_ID);
  mkdirSync(home, { recursive: true });
  const file = join(home, 'last-tick.json');
  const temporary = `${file}.${process.pid}.tmp`;
  const value = readPrescriptionLatency(root, Date.parse(at));
  writeFileSync(temporary, JSON.stringify({ ...report, at, kpiLine: `${tickKpiLine(primary, value?.p50Min ?? null)}${value ? ` · verified ${value.verified} · self-healed ${value.selfHealed}` : ''}` }));
  renameSync(temporary, file);
}

export function registerGuardianCommands(loop: Command): void {
  const g = loop.command('guardian').description('수호자 (guardian) — loop agent v2: sanitize test universes · route to the least-loaded local host · hand capacity vs ready supply · voice (loop:guardian)');
  // An explicit, fixture-only door: never consumes live inboxes or reaches the operational host catalog.
  g.command('onboard-simulate <message>').description('Run res:onboard:<host> against an isolated JSON fixture (no real registration)')
    .requiredOption('--fixture <path>', 'JSON map of simulated host inputs')
    .option('--mail-isolated', 'deliver through a new disposable mail and registry universe')
    .action(async (message: string, o: { fixture: string; mailIsolated?: boolean }) => {
      try {
        const { OnboardSimulation } = await import('../res-graphs/onboard-simulation.js');
        const { runNode } = await import('../res-graphs/res-nodes.js');
        const hosts = JSON.parse(readFileSync(o.fixture, 'utf8'));
        if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) throw new Error('fixture must be a host map');
        if (o.mailIsolated) {
          const { runIsolatedOnboardMail } = await import('../res-graphs/onboard-mail-isolated.js');
          const receipt = runIsolatedOnboardMail(message, hosts);
          console.log(JSON.stringify(receipt));
          if (receipt.result.outcome !== 'registered') process.exitCode = 1;
          return;
        }
        const result = runNode('onboard-simulate', { nodeInput: { message } }, { onboardSimulation: new OnboardSimulation(hosts) });
        console.log(JSON.stringify(result));
        if (result.outcome !== 'registered') process.exitCode = 1;
      } catch (error) { console.error(`guardian onboard-simulate: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
  g.command('tick').description('One wake: sanitize → route → hand-scale proposals → report, then voice turns for waiting mail')
    .option('--dry-run', 'List orphan browser candidates without running the tick').option('--json').action(async (o: { json?: boolean; dryRun?: boolean }) => {
    try {
      const { guardianLive } = await import('./live.js');
      const live = guardianLive();
      try {
        if (o.dryRun) {
          const browsers = [...planGuardian(live.view).reap].flatMap(([host, rows]) =>
            rows.filter(c => c.userDataDir).map(({ pid, pgid, ageMs, cpu, userDataDir }) => ({ host, pid, pgid, ageMs, cpu, userDataDir })));
          console.log(JSON.stringify({ browsers, unreadable: [...live.view.procs].filter(([, rows]) => !rows).map(([h]) => h) }));
          return;
        }
        const report = runGuardian(live.view, live.ports);
        const inbox = await guardianOwnInbox(live);
        const voice = inbox ? inbox.answered : 0;
        const summary = { ...report, voice, ...(inbox ? { inbox } : {}) };
        await writeGuardianTick(live.stateRoot, new Date().toISOString(), summary);
        await (await import('../loop-agent/live.js')).liveJournalRollup(GUARDIAN_ID); // SUPERVISOR-CORRECTION-JOURNAL
        console.log(o.json ? JSON.stringify(summary) : `guardian ${report.level} · reaped ${JSON.stringify(report.reaped)} · route ${report.route ?? '-'} · max load/ncpu ${report.kpi.maxRatio?.toFixed(2) ?? '?'} (over: ${report.kpi.overloaded.join(',') || 'none'})${report.kpi.unnormalized !== undefined ? ` · 미정상화 사건 ${report.kpi.unnormalized ?? '?'} (target 0)` : ''} · proposals ${report.proposals.length} · → OP ${report.escalations.length} · voice ${voice}`);
      } finally { live.close(); }
    } catch (e) { console.error(`guardian tick: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
  g.command('pulse').description('The thin body (LLM 0 · every trigger tick): aggregate hosts · supervisors → KPI table → spawn due sub-agents (맥박 · 임대관 · 연료관 · 대식세포 …) → final route')
    .option('--json').action(async (o: { json?: boolean }) => {
      try {
        const { runGuardianPulseTurn, pendingPulseTimeouts } = await import('../kit/guardian-pulse/pulse-turn.js');
        const turn = await runGuardianPulseTurn(stateRoot(), async (step) => {
        const t0 = Date.now();
        step('prepare');
        const { livePulseDeps, runResidentPulse } = await import('./pulse.js');
        const { wakeSpotWorkers } = await import('../kit/gate-desk/spot-wake.js');
        // GUARDIAN-PULSE-BUDGET: a brain turn (≤ brain_timeout_sec each) starts only inside pulse_budget_sec — past it the turn waits
        // for the next pulse (named in the report), so the trigger node (600 s) always sees the pulse end
        const pastBudget = async (): Promise<boolean> => Date.now() - t0 > (await import('./def.js')).gp('pulse_budget_sec') * 1000;
        // GUARDIAN-FULL-ELAN · WORKER-UNIFY: idle = the census — the ONE worker census (hand pool ⊕ els panes ⊕ worker registry ·
        // async) is read once before the sync pulse — VM hands and ACP harness children count · unreadable = unknown (null)
        step('census');
        const census = await (await import('../worker/census.js')).liveWorkerCensus().catch(() => null);
        const d = { ...livePulseDeps(), census: () => census };
        // OP-PHASE-LEDGER: after the pulse, one observed ⊕ capacity row and the signature of any pending resource plan (kit/op-phase)
        const phase = (await import('../kit/op-phase/live.js')).phaseTickBegin('GUARDIAN', (await import('./def.js')).guardianDef().policies);
        try {
          // Read once before the synchronous body. No registry verdict or slow sub-agent gates reclaim detection.
          let spotReclaim: unknown;
          if (d.probes().some(p => !p.reachable)) {
            try {
              const spot = await import('../res-graphs/spot-workers.js');
              const deps = spot.liveDeps({ input: { vars: { stateRoot: d.stateRoot } } });
              deps.now = d.now;
              spotReclaim = await spot.nodeWatch(deps, 'lease');
            } catch (e) { spotReclaim = { error: String(e) }; }
          }
          step('certificate-watch');
          try {
            const { watchCertificates, certificateTargets } = await import('../kit/cert-watch/index.js');
            await watchCertificates(d.stateRoot, certificateTargets, d.now, d.post);
          } catch (e) { console.error(`certificate watch: ${String(e)}`); }
          step('resident-pulse');
          const r = runResidentPulse(d);
          const timeouts = pendingPulseTimeouts(stateRoot());
          Object.assign(r, { pulseTimeoutCursor: timeouts.cursor, ...(timeouts.rows.length ? { pulseTimeouts: timeouts.rows } : {}) });
          if (spotReclaim) Object.assign(r, { spotReclaim });
          phase.finish();
          try {
            const { relayCapacityTick } = await import('../llm/brain-relay/capacity.js');
            Object.assign(r, { relayCapacity: await relayCapacityTick() });
          } catch (e) { Object.assign(r, { relayCapacity: { error: String(e) } }); }
          // GUARDIAN-TO-ELAN: the judge organ — one brain-grade turn per new fire (kit/fire judgeFires · picks only from the declared
          // table · no step left = blocked → the next pulse cards the first-class owner; rung 1 already ran)
          try {
            const def = (await import('./def.js')).guardianDef();
            if (await pastBudget()) Object.assign(r, { fireJudge: { deferred: 'pulse past pulse_budget_sec' } });
            else for (const s of def.subs) if (s.kind === 'fire' && s.fire?.brain) {
              if (await pastBudget()) { Object.assign(r, { fireJudge: { deferred: `pulse past pulse_budget_sec before ${s.id}` } }); break; }
              // GUARDIAN-FULL-ELAN: the one brain port of the shared resident form (kit/elan-resident liveElanBrain — a uses.yaml grade,
              // a route id or an ACP ref · no silent fallback to the coordinator LLM)
              const llm = (await import('../kit/elan-resident/live.js')).liveElanBrain(GUARDIAN_ID, s.fire.brain.grade, (await import('./def.js')).gp('brain_timeout_sec') * 1000);
              const existence = [def.soul?.purpose ?? '', ...(def.soul?.serves ?? []).map(x => `섬기는 이: ${x}`), `목표: ${def.goal}`].filter(Boolean).join('\n');
              const kpiTree = def.kpis.map(k => `- ${k.name}${k.target !== null && k.target !== undefined ? ` 목표 ${String(k.target)}` : ''}`).join('\n');
              Object.assign(r, { fire: await (await import('../kit/fire/index.js')).judgeFires(s.fire, { stateRoot: d.stateRoot, agent: GUARDIAN_ID, sub: s.id, now: d.now, existence, kpiTree, llm }) });
            }
          } catch (e) { Object.assign(r, { fireJudge: { error: e instanceof Error ? e.message : String(e) } }); }
          // GUARDIAN-FULL-ELAN — the shared resident organs (kit/elan-resident withElanOrgans via ./pulse: self-check ⊕ budgeted brain)
          // over this pulse: «every sub green while the world shows idle hands / broken VM hosts / stale drains» past
          // elan.self_check.after_min = one contradiction line through the voice door ⊕ one brain turn picking this body's own
          // (action, target) pairs — the next pulse runs them through its ports. No brain = the rules alone.
          try {
            const def = (await import('./def.js')).guardianDef();
            const spec = def.compiled?.elan ?? null;
            if (spec && r.elan && await pastBudget()) Object.assign(r, { elanOrgans: { deferred: 'pulse past pulse_budget_sec' } });
            else if (spec && r.elan) {
              const { runPulseElan } = await import('../kit/elan-resident/pulse.js');
              const { liveElanOrganDeps } = await import('../kit/elan-resident/live.js');
              const { withVoiceDoor } = await import('../kit/mail-door/voice-door.js');
              const { gp } = await import('./def.js');
              const existence = [def.soul?.purpose ?? '', ...(def.soul?.serves ?? []).map(x => `섬기는 이: ${x}`), `목표: ${def.goal}`].filter(Boolean).join('\n');
              const res = await runPulseElan(spec, liveElanOrganDeps(GUARDIAN_ID, d.stateRoot, existence), {
                agentId: GUARDIAN_ID, address: 'GUARDIAN', supervisor: 'OP', now: d.now,
                kpi: { name: 'subs_kpi_breached', target: gp('subs_kpi_breached_max'), dir: 'at_most', unit: '서브' },
                value: r.elan.value, unobservable: r.elan.unobservable, facts: r.elan.facts, facet: r.elan.facet, acted: r.elan.acted,
                actions: ['assign-proposal', 'review-cap-raise', 'register-graph', 'flap-hold', 'catalog-mark', 'lease-close', 'swarm-reclaim', 'input-cut', 'vm-burst', 'route-away', 'reap', 'refresh-key', 'refresh-fuel', 'mirror-push', 'lease-renew', ...(await import('../kit/res-organs/world-rows.js')).WORLD_ACTIONS, ...Object.keys(spec.contract?.graphOrgans ?? {})],
              }, d.stateRoot);
              const post = withVoiceDoor(def.compiled?.voice.door ?? null, ['OP'], d.post);
              for (const i of res.incidents) post(`${i.key}:${d.now.toISOString().slice(0, 10)}`, i.owner, i.detail);
              Object.assign(r, { elanOrgans: { kpi: res.kpi, picks: res.picks.map(p => `${p.action} ${p.target}`), incidents: res.incidents.map(i => i.key) } });
            }
          } catch (e) { Object.assign(r, { elanOrgans: { error: e instanceof Error ? e.message : String(e) } }); }
          // GATE-DESK 2b (내부 문서 `GATE-INTAKE` §6): answer the desk's scale requests — signed resource plan ⊕ res-budget.yaml ⊕
          // flap cooldown → lease / release → one room row (kit/gate-desk capacity.ts decideCapacity) · never blocks the pulse
          try {
            const c = (await import('../kit/gate-desk/live.js')).liveGuardianCapacity(d.stateRoot);
            if (c?.responses.length || c?.cooldowns.length) Object.assign(r, { gateDesk: { spot: wakeSpotWorkers(d.stateRoot, c.responses, new Date()), responses: c.responses.map(x => `${x.requestId} ${x.decision} ${x.grantedSlots} ${x.hosts.join(',')}`), cooldowns: c.cooldowns.map(x => `${x.host} → ${x.until}`) } });
          } catch (e) { Object.assign(r, { gateDesk: { error: e instanceof Error ? e.message : String(e) } }); }
          // LOOP-TAB-PARITY step 2: the pulse is the guardian's only live tick (graphs/triggers/guardian.yaml) — its own mail, ✋ and
          // bus pass ride it (the voice's view is built only when something waits). 11-30: 3 of 85 questions answered — the voice ran
          // only on `guardian tick`, which no trigger calls.
          step('report-and-mail');
          await (await import('../kit/tick-clock/report-then-mail.js')).reportThenMail(r, { startedMs: t0, endPolicy: 'pulse_mail_end_sec', policies: (await import('./def.js')).guardianDef().policies,
            write: report => writeGuardianTick(stateRoot(), new Date().toISOString(), report), mail: () => guardianOwnInbox(undefined, () => d.probes()) });
          console.log(o.json ? JSON.stringify(r) : `guardian pulse ${r.level} · changes ${r.changes.length} · spawned ${r.spawned.join(', ') || '-'} · reaped lines ${r.reaped.length} · route ${r.route ?? '-'}${timeouts.rows.length ? ` · pulse timeouts ${timeouts.rows.map(c => c.why).join('; ')}` : ''}`);
        } finally { d.close(); }
        return { at: new Date().toISOString() };
        });
        if ('skipped' in turn) console.log(o.json ? JSON.stringify(turn) : `guardian pulse skipped · holder pid ${turn.holder?.pid ?? '?'} · since ${turn.holder?.startedAt ?? '?'} · step ${turn.step}`);
      } catch (e) { console.error(`guardian pulse: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  // GUARDIAN-V4: one sub as its own process — the detached pulse launches this; the last stdout line is the result JSON
  // GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL: one world door action as its own process (the pulse never waits on ssh / onboarding) —
  // the steps of graphs/policies/guardian-world-rows.yaml with the vars the pulse filled · the result row lands in world-actions.jsonl
  g.command('world-door <action>').description('GUARDIAN-SUPER-ELAN child: run one world door action (guardian-world-rows.yaml) with --vars JSON; result → world-actions.jsonl')
    .requiredOption('--vars <json>').option('--json')
    .action(async (action: string, o: { vars: string; json?: boolean }) => {
      const wl = await import('../kit/res-organs/world-rows-live.js');
      const root = stateRoot();
      const od = await import('../kit/onboard-done/index.js');
      const vars = JSON.parse(o.vars) as Record<string, string>;
      const policy = wl.loadWorldRowsPolicy();
      const door = policy.doors[action];
      const r = action === 'spot-onboard'
        ? (() => {
          const why = od.spotOnboardBlock((require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js'))
            .resourceFacts().hosts.find(f => f.host === vars.target));
          return { ok: !why, line: why ?? 'ready', failed: why ? [why] : [] };
        })()
        : action === 'host-revive'
        ? await (await import('../kit/res-organs/host-revive.js')).reviveHost(vars.target ?? '', { probe: (await import('./hosts.js')).probeHost })
        : action === 'suspect'
        ? wl.suspectDoor(root, policy, vars)
        : door && action === 'disk-reclaim'
        ? wl.diskReclaimDoor(root, door, vars, policy.forbidArgv, wl.liveDoorExec)
        : door ? wl.runDoor(door, vars, policy.forbidArgv, wl.liveDoorExec) : { ok: false, line: `문 없음 ${action}`, failed: [action] };
      const at = new Date().toISOString();

      if (action !== 'suspect') wl.appendAct(root, action === 'account-lease' && vars.detectedAt
        ? (await import('../kit/immune/account-patrol.js')).accountReceipt(vars.target ?? '', vars.detectedAt, at, r.ok)
        : { at, action, target: vars.target ?? '', ok: r.ok, line: `[door] ${r.line}`.slice(0, 300), via: 'auto' });
      console.log(o.json ? JSON.stringify({ action, ...r }) : `${action} ${vars.target ?? ''} ${r.ok ? 'ok' : 'fail'} — ${r.line}`);
      if (!r.ok) process.exitCode = 1;
    });
  // WORKTREE-CHURN-FSEVENTS (P0 · 대표 12-09 09:3x): the guardian's worktree reclaimer (kit/reap/worktree-reclaim) — idle · clean ·
  // merged · old trees only · `git worktree remove` (never --force) · dry without --apply · one ledger row per run
  g.command('worktree-reclaim').description('WORKTREE-CHURN-FSEVENTS: return idle · clean · merged · old git worktrees (guardian-world-rows.yaml worktrees:) — dry unless --apply')
    .option('--apply').option('--merged-heads <path>', 'JSON file containing merged PR head SHAs')
    .option('--github-list', 'list only: also consider work on GitHub branches or PRs after six hours').option('--json')
    .action(async (o: { apply?: boolean; mergedHeads?: string; githubList?: boolean; json?: boolean }) => {
      if (o.apply && o.githubList) { console.error('--github-list is listing only'); process.exitCode = 1; return; }
      const { readFileSync } = await import('node:fs');
      const wl = await import('../kit/res-organs/world-rows-live.js');
      let mergedHeads: ReadonlySet<string> | undefined;
      if (o.mergedHeads) {
        const raw = JSON.parse(readFileSync(o.mergedHeads, 'utf8')) as unknown;
        if (Array.isArray(raw)) mergedHeads = new Set(raw.filter((x): x is string => typeof x === 'string'));
      }
      const { run, blind } = wl.runPolicyWorktreeReclaim(stateRoot(), new Date(), { apply: !!o.apply, mergedHeads, githubList: o.githubList });
      // an apply that could not judge a single tree is a failed act, not a quiet success (the outcome ledger read it as «done»)
      if (blind) process.exitCode = 1;
      console.log(o.json ? JSON.stringify(run) : `worktrees ${run.total} · judged ${run.judged} · ${run.apply ? 'removed' : 'would remove'} ${run.removed.length} · kept ${Object.entries(run.kept).map(([k, v]) => `${k} ${v}`).join(' · ') || '-'}`);
    });
  // LAUNCH-ON-LIVE-SUPPLY (P0 · body half): a launch door asks for a body receipt before it starts anything on a host — receipt or refusal
  // (수호자 항원) is one line in {stateRoot}/supply/ledger.jsonl · exit 3 = refused (the door must not launch)
  g.command('body-receipt').description('LAUNCH-ON-LIVE-SUPPLY: issue a body receipt for (host, purpose) from the live supply facts — exit 3 = refused')
    .requiredOption('--host <h>').requiredOption('--purpose <p>').option('--verify <id>', 'verify an issued receipt for this host instead').option('--json')
    .action(async (o: { host: string; purpose: string; verify?: string; json?: boolean }) => {
      const br = await import('../kit/res-organs/body-receipt.js');
      if (o.verify) { const v = br.verifyBodyReceipt(stateRoot(), o.verify, o.host, Date.now()); console.log(o.json ? JSON.stringify(v) : v.ok ? 'ok' : v.why); if (!v.ok) process.exitCode = 3; return; }
      const wl = await import('../kit/res-organs/world-rows-live.js');
      const wt = await import('../kit/reap/worktree-reclaim.js');
      const { resRoot } = await import('../res-graphs/burst.js');
      const { seatStateRoot } = await import('../loop-agent/bodies/run-lifecycle-shared.js');
      const policy = wl.loadWorldRowsPolicy();
      const nowMs = Date.now();
      const host = wl.liveHostViews(stateRoot(), resRoot(seatStateRoot()), nowMs).find(h => h.host === o.host) ?? null;
      const worktrees = (() => { try { return { total: wt.listWorktrees(policy.worktrees.repoGit).length }; } catch { return null; } })();
      const r = br.judgeBody({ host, worktrees, purpose: o.purpose, nowMs }, policy, policy.bodyReceipt);
      br.appendSupply(stateRoot(), r);
      console.log(o.json ? JSON.stringify(r) : r.kind === 'body-receipt' ? `${r.id} ${r.host} ${r.purpose} ~${r.expiresAt}` : `항원 ${r.host} ${r.purpose}: ${r.failed.join(' · ')}`);
      if (r.kind !== 'body-receipt') process.exitCode = 3;
    });
  // GUARDIAN-QUARTERMASTER ⊕ SUPPLY-REQUISITION-SPEC (대표 12-09 10:2x–10:3x): the supply bill — who · what · shape · how_many (⊕ spot_ok ·
  // brain) → the shape preset (graphs/policies/supply-contracts.yaml) → paired receipts (body ⊕ brain) under one requisition id. One
  // refusal reason: shape 없음/모름. A body that fails its judge is a 항원 line; a brain on the credit path or off the ladder is refused.
  g.command('requisition').description('GUARDIAN-QUARTERMASTER: supply bill (who · what · shape · how_many) → paired body ⊕ brain receipts (supply-contracts.yaml) — exit 3 = not supplied')
    .requiredOption('--who <seat>').requiredOption('--what <id>').requiredOption('--shape <preset>').option('--how-many <n>', 'concurrent bodies', '1')
    .option('--no-spot', 'no spot bodies').option('--brain <ref>', 'one brain preference').option('--json')
    .action(async (o: { who: string; what: string; shape: string; howMany: string; spot: boolean; brain?: string; json?: boolean }) => {
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const rq = await import('../kit/res-organs/requisition.js');
      const br = await import('../kit/res-organs/body-receipt.js');
      const wl = await import('../kit/res-organs/world-rows-live.js');
      const wt = await import('../kit/reap/worktree-reclaim.js');
      const { resRoot } = await import('../res-graphs/burst.js');
      const { seatStateRoot } = await import('../loop-agent/bodies/run-lifecycle-shared.js');
      const { spawnElanousSync } = await import('../instance/spawn-elanous.js');
      const root = stateRoot(); const nowMs = Date.now();
      const contracts = rq.parseSupplyContracts(readFileSync(join(import.meta.dir, '../../graphs/policies/supply-contracts.yaml'), 'utf8'));
      const f = rq.fillRequisition({ who: o.who, what: o.what, shape: o.shape, howMany: Number(o.howMany), spotOk: o.spot, ...(o.brain ? { brain: o.brain } : {}) }, contracts, nowMs);
      const ledger = (row: Record<string, unknown>): void => { const { appendFileSync, mkdirSync } = require('node:fs') as typeof import('node:fs'); mkdirSync(join(root, 'supply'), { recursive: true }); appendFileSync(br.supplyLedgerPath(root), `${JSON.stringify({ ...row, by: 'GUARDIAN' })}\n`); };
      if ('refused' in f) { ledger({ at: new Date(nowMs).toISOString(), kind: 'requisition-refused', who: o.who, what: o.what, shape: o.shape, why: f.refused }); console.log(o.json ? JSON.stringify(f) : f.refused); process.exitCode = 3; return; }
      ledger({ at: f.at, kind: 'requisition', id: f.id, who: f.who, what: f.what, shape: f.shape, howMany: f.howMany, spotOk: f.spotOk, brain: f.brain, estCalls: f.preset.estCalls });
      const policy = wl.loadWorldRowsPolicy();
      const worktrees = (() => { try { return { total: wt.listWorktrees(policy.worktrees.repoGit).length }; } catch { return null; } })();
      const views = wl.liveHostViews(root, resRoot(seatStateRoot()), nowMs);
      const judged = views.map(h => ({ h, r: br.judgeBody({ host: h, worktrees: f.preset.body.worktree ? worktrees : { total: 0 }, purpose: f.preset.body.purpose, nowMs }, policy, { ...policy.bodyReceipt, ttlMin: f.preset.receiptTtlMin }) }));
      const hosts = rq.pickBodies(judged.filter(x => x.r.kind === 'body-receipt').map(x => ({ host: x.h.host, spot: x.h.spot, loadPerCpu: x.h.load1 !== null && x.h.ncpu ? x.h.load1 / x.h.ncpu : null })), f);
      const out: Array<Record<string, unknown>> = [];
      for (const host of hosts) {
        const body = judged.find(x => x.h.host === host)!.r as import('../kit/res-organs/body-receipt.js').BodyReceipt;
        const bodyRow = { ...body, requisition: f.id }; ledger({ ...bodyRow, side: 'body' });
        let brain: Record<string, unknown> = { ok: true, why: 'no brain for this shape' };
        if (f.preset.brain.use !== 'none') {
          const r = spawnElanousSync(['llm', 'pick', '--use', f.preset.brain.use, '--host', host, '--json', ...(f.brain ? ['--provider', f.brain.split(':')[0]!] : [])], { encoding: 'utf8', timeout: 60_000 });
          let pick: { provider?: string; account?: string; model?: string; verdict?: string; why?: string } = {};
          try { pick = JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() ?? '{}'); } catch { pick = {}; }
          const allowed = rq.brainAllowed(f.preset, pick.provider ?? null);
          const subscription = pick.verdict === 'subscription';
          brain = { ok: allowed.ok && subscription, provider: pick.provider ?? null, account: pick.account ?? null, model: pick.model ?? null, verdict: pick.verdict ?? null, why: !subscription ? `verdict ${pick.verdict ?? '?'} — not the subscription path (${pick.why ?? ''})`.slice(0, 160) : allowed.why };
        }
        ledger({ at: new Date(nowMs).toISOString(), kind: brain.ok ? 'brain-receipt' : 'antigen', side: 'brain', requisition: f.id, host, ...brain });
        out.push({ host, body: body.id, brain });
      }
      const supplied = out.filter(x => (x.brain as { ok: boolean }).ok).length;
      const res = { requisition: f.id, shape: f.shape, howMany: f.howMany, supplied, bodies: out, refusedHosts: judged.filter(x => x.r.kind !== 'body-receipt').length };
      console.log(o.json ? JSON.stringify(res) : `${f.id} ${f.shape} ×${f.howMany} → ${supplied} supplied ${out.map(x => `${x.host}(${(x.brain as { ok: boolean; account?: string }).ok ? (x.brain as { account?: string }).account ?? 'no-brain' : '두뇌 거절'})`).join(' · ')}`);
      if (supplied < f.howMany) process.exitCode = 3;
    });
  g.command('sub <id>').description('GUARDIAN-V4 child: run ONE sub-agent of agent.yaml and print its result {kpi, actions} as the last line (the pulse harvests it)')
    .action(async (id: string) => {
      const { livePulseDeps, runResidentPulse } = await import('./pulse.js');
      const census = id === 'patrol' ? await (await import('../worker/census.js')).liveWorkerCensus().catch(() => null) : null;
      const d = { ...livePulseDeps(new Date(), id as import('./subagents.js').SubAgentId), census: () => census };
      try {
        const r = runResidentPulse(d);
        if (!r.subResult) throw new Error(`sub ${id} gave no result`);
        process.stdout.write(`${JSON.stringify(r.subResult)}\n`);
      } catch (e) { console.error(`guardian sub ${id}: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
      finally { d.close(); }
    });
  // KEYS-PROACTIVE-REFRESH: the 열쇠지기's action — the CLI's own refresh of ONE codex home, verified on disk (times only, never values)
  g.command('key-refresh').description('열쇠지기: refresh one CODEX_HOME by the codex CLI\'s own flow (app-server account/read refreshToken) and verify last_refresh advanced — prints times only')
    .requiredOption('--home <dir>', 'the CODEX_HOME directory').option('--json').action(async (o: { home: string; json?: boolean }) => {
      const { refreshCodexHome } = await import('../kit/credential-keeper/index.js');
      const { gp } = await import('./def.js');
      const r = await refreshCodexHome(o.home.replace(/^~(?=\/|$)/u, (await import('node:os')).homedir()), { timeoutMs: gp('key_refresh_timeout_sec') * 1000 });
      console.log(o.json ? JSON.stringify(r) : `${r.ok ? 'refreshed' : 'NOT refreshed'} ${o.home} · ${r.line} · access exp ${r.before.expiresAt ? new Date(r.before.expiresAt).toISOString() : '-'} → ${r.after.expiresAt ? new Date(r.after.expiresAt).toISOString() : '-'}`);
      if (!r.ok) process.exitCode = 1;
    });
  g.command('world').description('World health in one screen — hosts (load/ncpu) · supervisors · fuel · the 7 sub-agents\' KPI').option('--json')
    .action(async (o: { json?: boolean }) => {
      const { readPulseSnapshot, renderWorld } = await import('./world.js');
      const { renderKpiTable } = await import('./subagents.js');
      const snap = readPulseSnapshot(stateRoot());
      if (o.json) { console.log(JSON.stringify(snap)); return; }
      console.log(snap ? `${renderWorld(snap.world)}\n— 서브 루프 에이전트 (pulse ${snap.at.slice(11, 16)}Z)\n${renderKpiTable(snap.kpi)}` : 'no pulse yet — eln loop guardian pulse');
    });
  g.command('status').description('Level · KPI · last tick · recent cases').option('--json').action((o: { json?: boolean }) => {
    const mem = guardianMemory(); const lvl = mem.level(); const s = mem.readState();
    let last: unknown = null; try { last = JSON.parse(readFileSync(join(butlerHome(stateRoot(), GUARDIAN_ID), 'last-tick.json'), 'utf8')); } catch { /* none */ }
    const cases = mem.cases(20);
    if (o.json) { console.log(JSON.stringify({ level: lvl, lastTickAt: s.lastTickAt, last, recent: cases })); return; }
    console.log([`guardian · level ${lvl.level} (by ${lvl.by} ${lvl.at}) · last tick ${s.lastTickAt ?? '—'}`, `last: ${JSON.stringify(last)?.slice(0, 300) ?? '—'}`,
      ...cases.slice(-10).map(c => `  ${c.at.slice(5, 16)} ${c.kind} ${c.subject} — ${c.why.slice(0, 110)}`)].join('\n'));
  });
  g.command('voice').description('els channel voice adapter: one JSON line {loop,from,channel,text,refs,messageId} on stdin → {text,evidence[],actions[]} · els channel voice guardian -- eln loop guardian voice')
    .action(async () => {
      let out: { text: string; evidence: string[]; actions: string[] };
      try {
        const line = (await Bun.stdin.text()).split('\n').map(l => l.trim()).find(Boolean) ?? '';
        const j = JSON.parse(line) as { loop?: string; from?: { seat?: string; pane?: string; role?: string }; channel?: string; text?: string; messageId?: string };
        if (j.loop && j.loop !== GUARDIAN_ID) throw new Error(`this adapter is loop:${GUARDIAN_ID}, not loop:${j.loop}`);
        if (typeof j.text !== 'string' || typeof j.messageId !== 'string') throw new Error('loop voice input needs {loop, from, channel, text, refs, messageId}');
        const { guardianLive } = await import('./live.js');
        const live = guardianLive();
        try {
          const from = (j.from?.seat?.replace(/^loop:/u, '') || j.from?.pane || j.from?.role || 'UNKNOWN').toUpperCase();
          const res = await voiceOnce(live, { id: j.messageId, from, body: j.text, at: new Date().toISOString(), channel: `els:${j.channel ?? 'channel'}` });
          out = { text: res.reply, evidence: res.refs.filter(r => /^[A-Za-z0-9._:/#@+-]{1,200}$/u.test(r)), actions: res.actions };
        } finally { live.close(); }
      } catch (e) { out = { text: `[수호자] 목소리 실패 — ${e instanceof Error ? e.message : String(e)} · RES 에 직접`, evidence: [], actions: [] }; process.exitCode = 1; }
      process.stdout.write(`${JSON.stringify(out)}\n`);
    });
}
