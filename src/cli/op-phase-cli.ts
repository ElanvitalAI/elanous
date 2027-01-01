// OP-PHASE-LEDGER — `eln phase …` (우산 내부 문서 `OP-PHASE` · kit src/kit/op-phase).
//   set <PHASE> [--land n] [--green n] [--budget-or $] [--budget-vm ₩] [--budget-hands $] [--until 22:00|2h|ISO] --why "<대표 원문>"
//   show · capacity · explain <actor>                       — desired vs observed · capacity table · one actor
//   propose <actor> --knob k=v… --why "<근거>"               — a supervisor's next proposal (non-blocking)
//   calibrate [--dry-run] [--adopt <id>] [--reject <id>]    — COS draft (sim-world) · OP decision
//   resource-plan · sign                                    — RES-PLANNER forecast · GUARDIAN signature
//   cos-tick · job run <key>                                — the COS v4 tick (submit / collect) · the job body
import type { Command } from 'commander';

export function registerPhaseCommands(program: Command): void {
  const ph = program.command('phase').description('OP phase ledger — one desired row (CEO «가속» · 숫자) every supervisor converges on · observed ⊕ capacity · COS calibration (sim-world) → OP decision');
  const ctx = async () => {
    const k = await import('../kit/op-phase/index.js');
    const l = await import('../kit/op-phase/live.js');
    const { elanousStateRoot } = await import('../autopilot/state-paths.js');
    return { k, l, root: elanousStateRoot() };
  };
  const fail = (e: unknown, code = 1): void => { console.error(`phase: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = code; };

  ph.command('set <phase>').description('Open a phase or set STANDING hourly targets · a budget over a human cap → refusal row + card, phase NOT set')
    .option('--land <n>', 'lands per hour').option('--green <n>', 'greens per hour')
    .option('--budget-or <usd>', 'OpenRouter USD/day').option('--budget-vm <krw>', 'VM KRW/month').option('--budget-hands <usd>', 'hand pool USD/day (signed with the world writer key until phase expiry)')
    .option('--shorten', 'Interactive decider only. Shorten the active phase with --until and --why')
    .option('--until <t>', '22:00 · 2h · 90m · ISO (default = the phase default · capped at its max)')
    .option('--why <text>', 'CEO 원문 or the reason', '').option('--by <seat>', 'who sets it', 'OP').option('--json')
    .action(async (phase: string, o: { land?: string; green?: string; budgetOr?: string; budgetVm?: string; budgetHands?: string; until?: string; shorten?: boolean; why: string; by: string; json?: boolean }) => {
      try {
        const { k, l, root } = await ctx();
        const now = new Date(); const policy = l.livePhasePolicy();
        const n = (v: string | undefined, name: string): number | undefined => { if (v === undefined) return undefined; const x = Number(v); if (!Number.isFinite(x) || x < 0) throw new Error(`--${name} ${v} 숫자 아님`); return x; };
        const untilMs = o.until === undefined ? null : k.parseUntil(o.until, now);
        if (o.until !== undefined && untilMs === null) throw new Error(`--until ${o.until} — 22:00 · 2h · 90m · ISO`);
        const budgets: Record<string, number> = {};
        for (const [key, v] of [['or_usd_day', n(o.budgetOr, 'budget-or')], ['vm_krw_month', n(o.budgetVm, 'budget-vm')], ['hands_usd_day', n(o.budgetHands, 'budget-hands')]] as const) if (v !== undefined) budgets[key] = v;
        if (o.shorten && (untilMs === null || !o.why.trim())) throw new Error('--shorten requires --until and --why');
        const req = { phase: phase.toUpperCase(), land: n(o.land, 'land'), green: n(o.green, 'green'), budgets, untilMs, by: o.by.toUpperCase(), why: o.why };
        if (req.phase === 'STANDING') {
          if (o.shorten) throw new Error('--shorten does not apply to STANDING');
          const row = k.decideStanding(req, policy, k.ledgerStanding(l.readRows(root), policy) ?? l.standingTargets(), now);
          l.appendRow(root, row);
          const line = `Standing targets · lands ${row.targets.landsPerHour}/h · greens ${row.targets.greensPerHour}/h · no expiry`;
          console.log(o.json ? JSON.stringify({ ok: true, row, line }) : line);
          return;
        }
        const r = l.liveSet(root, req, now);

        if (!r.ok) {
          if (r.row) { l.appendRow(root, r.row); console.error(l.raiseCard(root, `op-phase-refusal:${r.row.id}`, 'OP', 'GUARDIAN', `[수호자 · 국면 예산 거부] ${phase.toUpperCase()} — ${r.error} · 사람 한도 밖 → 대표 결정 (요청 by ${o.by.toUpperCase()} «${o.why.slice(0, 200)}»)`, now)); }
          if (o.json) console.log(JSON.stringify({ ok: false, error: r.error, row: r.row }));
          fail(r.error, r.row ? 3 : 2); return;
        }
        let committed = r.row;
        if (r.row.budgets.hands_usd_day !== undefined) {
          const { setPhaseHandBudget } = await import('../kit/ops-values/live.js');
          const result = await setPhaseHandBudget(r.row, root, o.shorten ? 'shorten' : 'renew');
          if (!result.ok) {
            if (o.json) console.log(JSON.stringify(result));
            fail(result.error, 3); return;
          }
          if (result.committed) committed = result.committed;
        } else {
          committed = l.appendRow(root, r.row, o.shorten ? 'shorten' : 'renew');
        }
        const kept = committed.until !== r.row.until;
        const line = `${kept ? 'Shortening refused. ' : ''}Phase ${committed.phase} · lands ${committed.targets.landsPerHour}/h · greens ${committed.targets.greensPerHour}/h${committed.until ? ` · ~${committed.until}` : ' · indefinite'}${r.clamped ? ' · clamped to phase limit' : ''} · ${committed.id} · supervisors update on the next tick (eln phase show)`;
        console.log(o.json ? JSON.stringify({ ok: true, kept, row: committed, line }) : line);
      } catch (e) { fail(e, 2); }
    });

  ph.command('show').description('desired vs observed per subscriber knob · target vs measured · the biggest gap and its owner').option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { k, l, root } = await ctx(); const now = Date.now();
        const { policy, active, rows } = l.liveActive(root, now);
        const defs = l.liveAgentDefs(policy);
        const rep = k.showReport(rows, defs.subs, defs.bases, active, l.measuredOf(l.verdictsNow(root, now, policy)), policy, now);
        console.log(o.json ? JSON.stringify({ ...rep, errors: defs.errors }) : `${k.renderShow(rep, now)}${defs.errors.length ? `\n⚠ phase 블록 오류: ${defs.errors.join(' · ')}` : ''}`);
      } catch (e) { fail(e); }
    });

  const goal = ph.command('goal').description('ORGAN-GOAL-BRIEF — the one goal every organ reads (one row in this ledger · it always expires)');
  const many = (v: string, all: string[]): string[] => [...all, v];
  goal.command('set').description('Write the goal (CEO or DIRECTOR only · replaces the one before)')
    .requiredOption('--release <v>', '0.4.24').requiredOption('--main <text>', 'the main goal in one line').requiredOption('--why <text>', 'why the CEO wants it')
    .requiredOption('--quote <text>', 'the CEO words it comes from').requiredOption('--by <seat>', 'CEO | DIRECTOR').requiredOption('--until <t>', '22:00 · 24h · ISO')
    .option('--done <text>', 'a done-when line (repeat)', many, []).option('--keep <text>', 'what must not be sacrificed (repeat)', many, [])
    .option('--priority <text>', "today's order, first = most important (repeat)", many, []).option('--dry-run', 'check and print, write nothing')
    .action(async (o: { release: string; main: string; why: string; quote: string; by: string; until: string; done: string[]; keep: string[]; priority: string[]; dryRun?: boolean }) => {
      try {
        const { k, l, root } = await ctx(); const now = new Date();
        const g = await import('../kit/op-phase/goal-brief.js'); const gl = await import('../kit/op-phase/goal-live.js');
        const r = g.decideGoal({ release: o.release, main: o.main, why: o.why, quote: o.quote, by: o.by.toUpperCase(), untilMs: k.parseUntil(o.until, now),
          doneWhen: o.done, keep: o.keep, priorities: o.priority }, gl.liveGoalPolicy(), now, k.rowId('goal', now.toISOString()));
        if ('error' in r) { fail(r.error, 2); return; }
        if (!o.dryRun) l.appendRow(root, r.row);
        console.log(`${g.goalBriefText({ goal: r.row })}\n${o.dryRun ? '(--dry-run · 쓰지 않음)' : r.row.id}`);
      } catch (e) { fail(e, 2); }
    });
  goal.command('show').description('the goal in force · --for = one organ: the goal ⊕ its duty').option('--for <actor>').option('--json')
    .action(async (o: { for?: string; json?: boolean }) => {
      try {
        const { root } = await ctx(); const now = new Date();
        const gl = await import('../kit/op-phase/goal-live.js');
        const duty = o.for ? gl.liveDuty(o.for) : null;
        if (o.for && !duty) { fail(`${o.for} 의 agent.yaml 이 없다`, 2); return; }
        console.log(o.json ? JSON.stringify({ ...gl.liveGoal(root, now.getTime()), ...(duty ? { duty } : {}) }) : [gl.liveGoalBrief(root, now), duty].filter(Boolean).join('\n\n'));
      } catch (e) { fail(e); }
    });

  ph.command('capacity').description('every subscriber\'s capacity (rate · room · queue · age · ceiling · knobs) ⊕ the newest resource plan · freshness').option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { k, l, root } = await ctx(); const now = Date.now();
        const { policy, rows } = l.liveActive(root, now);
        const defs = l.liveAgentDefs(policy);
        const signed = k.signedResourcePlan(rows);
        const pending = k.unsignedResourcePlans(rows);
        if (o.json) { console.log(JSON.stringify({ capacity: defs.subs.map(s => k.latestCapacity(rows, s.actor)), resourcePlan: signed, pending: pending.map(p => p.id) })); return; }
        const age = signed ? Math.round((now - Date.parse(signed.at)) / 60_000) : null;
        console.log(`${k.renderCapacity(rows, defs.subs, policy, now)}\n자원 계획(${policy.resource.planner} → 서명 ${policy.resource.signer}): ${signed ? `${signed.id} · ${age}분 전${age! > policy.resource.staleAfterMin ? ' ⚠ 오래됨' : ''} · 용량 ${Object.entries(signed.capacity).map(([a, v]) => `${a}=${v ?? '?'}`).join(' ')} · 비용 ${Object.entries(signed.cost).map(([a, v]) => `${a}=${v ?? '?'}`).join(' ')}` : '⚠ 서명된 계획 없음'}${pending.length ? ` · 서명 대기 ${pending.length}` : ''}`);
      } catch (e) { fail(e); }
    });

  ph.command('explain <actor>').description('one actor: its phase table · knobs base/want/actual · last observed ⊕ capacity · proposals · calibrations naming it').option('--json')
    .action(async (actor: string, o: { json?: boolean }) => {
      try {
        const { k, l, root } = await ctx(); const now = Date.now();
        const { policy, active, rows } = l.liveActive(root, now);
        const defs = l.liveAgentDefs(policy);
        const a = actor.toUpperCase();
        const sub = defs.subs.find(s => s.actor === a || s.agentId === actor);
        const obs = sub ? k.latestObserved(rows, sub.actor) : null;
        const cap = sub ? k.latestCapacity(rows, sub.actor) : null;
        const props = rows.filter(r => r.type === 'proposal' && r.actor === (sub?.actor ?? a)).slice(-5);
        const cals = rows.filter(r => r.type === 'calibration' && r.decision === 'recommended' && JSON.stringify(r.diff ?? {}).includes(`"${sub?.actor ?? a}"`)).slice(-3);
        if (o.json) { console.log(JSON.stringify({ sub, active, observed: obs, capacity: cap, proposals: props, calibrations: cals })); return; }
        if (!sub) { console.log(`${a}: 국면 구독 없음(agent.yaml phase: 블록 없음) — 손잡이는 자기 policies 그대로${defs.bases[a] ? '' : ' · 알 수 없는 주체'}`); return; }
        const out = [`${sub.actor} (graphs/loop-agents/${sub.agentId}/agent.yaml phase:) · 지금 국면 ${active.phase}${active.desiredId ? ` (${active.desiredId})` : ''}`];
        out.push(`손잡이                    ${Object.keys(policy.phases).map(p => p.padEnd(13)).join('')}기본   결정   실제`);
        for (const [knob, tbl] of Object.entries(sub.knobs)) {
          const base = defs.bases[sub.actor]?.[knob];
          out.push(`${knob.padEnd(25)} ${Object.keys(policy.phases).map(p => String(tbl[p] ?? '·').padEnd(13)).join('')}${String(base ?? '?').padEnd(6)} ${String(base === undefined ? '?' : k.knobValue(sub, active, knob, base)).padEnd(6)} ${obs?.knobs[knob]?.actual ?? '?'}`);
        }
        out.push(`observed: ${obs ? `${obs.at} · ${obs.ok ? '수렴' : '다름'}${obs.dissent ? ` · 반대 의견 «${obs.dissent}»` : ''}` : '없음'}`);
        out.push(`capacity: ${cap ? `${cap.at} · ${Object.entries(cap.fields).map(([f, v]) => `${f}=${v ?? '?'}`).join(' ')}${cap.why.startsWith('stale capacity source:') ? ` · ${cap.why}` : ''}` : '없음'}`);
        for (const p of props) if (p.type === 'proposal') out.push(`제안 ${p.at.slice(5, 16)} ${JSON.stringify(p.knobs)} «${p.why.slice(0, 80)}»`);
        for (const c of cals) if (c.type === 'calibration') out.push(`보정 ${c.id} ${JSON.stringify(c.diff?.[sub.actor] ?? {})}`);
        console.log(out.join('\n'));
      } catch (e) { fail(e); }
    });

  ph.command('propose <actor>').description('a supervisor\'s next proposal for its own knobs (non-blocking · COS reads it on the next calibration)')
    .requiredOption('--knob <k=v...>', 'knob=value (repeatable)').option('--why <text>', 'the measured reason', '').option('--evidence <k=v...>', 'measured numbers').option('--json')
    .action(async (actor: string, o: { knob: string[]; why: string; evidence?: string[]; json?: boolean }) => {
      try {
        const { k, l, root } = await ctx(); const now = new Date();
        const { policy, active } = l.liveActive(root, now.getTime());
        const sub = l.liveAgentDefs(policy).subs.find(s => s.actor === actor.toUpperCase() || s.agentId === actor);
        if (!sub) throw new Error(`${actor}: 국면 구독 없음 — 제안은 자기 phase.knobs 만`);
        const kv = (xs: readonly string[] = []): Record<string, number | string> => Object.fromEntries(xs.map(x => { const [a, b] = x.split('='); const nb = Number(b); return [a!, Number.isFinite(nb) ? nb : String(b)]; }));
        const knobs = kv(o.knob); for (const [a, v] of Object.entries(knobs)) if (typeof v !== 'number') throw new Error(`--knob ${a}=${v} 숫자 아님`);
        const row = k.proposalRow(sub, active.phase, knobs as Record<string, number>, kv(o.evidence), o.why || '감독자 제안', now);
        l.appendRow(root, row);
        console.log(o.json ? JSON.stringify(row) : `제안 ${row.id} ${sub.actor} ${JSON.stringify(row.knobs)} — COS 다음 보정에 반영`);
      } catch (e) { fail(e, 2); }
    });

  ph.command('calibrate').description('COS draft: facts ⊕ effect ⊕ bottleneck ⊕ sim-world dry-run (seeds · mean±sd) → best plan · --adopt/--reject = OP decision')
    .option('--dry-run', 'run the sim-world compare here and print the table (writes nothing)')
    .option('--adopt <id>', 'OP adopts a recommended calibration → one desired row').option('--reject <id>', 'OP rejects it (inside the reject window: COS never adopts it · after a delegated adoption: the prior knobs come back)')
    .option('--why <text>', 'reason (reject)', '').option('--by <seat>', 'decider', 'OP').option('--json')
    .action(async (o: { dryRun?: boolean; adopt?: string; reject?: string; why: string; by: string; json?: boolean }) => {
      try {
        const { l, root } = await ctx(); const now = new Date();
        if (o.adopt) { const r = l.adoptCalibration(root, o.adopt, o.by.toUpperCase(), now); console.log(o.json ? JSON.stringify(r) : `채택 ${o.adopt} → ${r.id} · 국면 ${r.phase} · 손잡이 ${JSON.stringify(r.knobs)} · 감독자 다음 틱 수렴`); return; }
        if (o.reject) { console.log(l.rejectCalibration(root, o.reject, o.by.toUpperCase(), o.why || '기각', now)); return; }
        const { calibrate } = await import('../kit/op-phase/calibrate.js');
        const { policy, active, rows } = l.liveActive(root, now.getTime(), { write: !o.dryRun });
        const defs = l.liveAgentDefs(policy);
        const out = calibrate({ policy, active, rows, subs: defs.subs, bases: defs.bases, verdicts: l.verdictsNow(root, now.getTime(), policy), now, sources: { verdicts: 'throughput rows (kit/op-phase/current-verdicts)', ledger: '{stateRoot}/op-phase/ledger.jsonl' } });
        if (!o.dryRun) l.appendRow(root, out.row);
        console.log(o.json ? JSON.stringify(out.row) : `${out.table}${o.dryRun ? '\n(--dry-run: 원장에 안 씀 · 정식 경로는 COS 틱 → job → OP 카드)' : ''}`);
      } catch (e) { fail(e); }
    });

  ph.command('resource-plan').description('RES-PLANNER tick: capacity moving average ⊕ budget caps → one resource-plan row (GUARDIAN signs on its pulse)').option('--json')
    .action(async (o: { json?: boolean }) => {
      try { const { l, root } = await ctx(); const r = l.resourcePlanRow(root, new Date()); l.appendRow(root, r); console.log(o.json ? JSON.stringify({ outcome: 'ok', row: r }) : `자원 계획 ${r.id} · 거부 사유 ${r.refusals.length} · 서명 대기`); }
      catch (e) { if (o.json) console.log(JSON.stringify({ outcome: 'fail' })); fail(e); }
    });
  ph.command('sign').description('GUARDIAN signs pending resource plans (also runs at the end of every guardian pulse)').option('--json')
    .action(async (o: { json?: boolean }) => {
      try { const { l, root } = await ctx(); const r = l.signResourcePlans(root, new Date()); console.log(o.json ? JSON.stringify(r) : r.length ? r.map(x => `${x.of} ${x.decision} — ${x.why}`).join('\n') : '서명 대기 없음'); } catch (e) { fail(e); }
    });

  // RECOVERY — the emergency path (대표 22:1x · the run doctor's rows · RUN-DOCTOR-HINTS detects the cluster)
  ph.command('recover').description('run doctor: same-cause surge → incident ⊕ phase-request rows · auto_enter → RECOVERY now (+ OP card, cancellable)')
    .requiredOption('--cause <key>', 'cause key').requiredOption('--count <n>', 'how many').requiredOption('--owner <seat>', 'the fix owner')
    .option('--hands <a,b>', 'hands hit', '').option('--kinds <a,b>', 'job kinds to hold', '').option('--cells <a,b>', 'the cause\'s cells (DSP stops assigning · the butler holds their signs)', '').option('--prs <n,m>', 'the cause\'s PRs (sign hold · desk hold)', '').option('--by <seat>', 'requester (default recovery.requester)')
    .option('--why <text>', 'one line').option('--json')
    .action(async (o: { cause: string; count: string; owner: string; hands: string; kinds: string; cells: string; prs: string; by?: string; why?: string; json?: boolean }) => {
      try {
        const { l, root } = await ctx(); const n = Number(o.count); if (!Number.isFinite(n) || n < 1) throw new Error(`--count ${o.count}`);
        const split = (x: string): string[] => x.split(',').map(t => t.trim()).filter(Boolean);
        const r = l.requestRecovery(root, { cause: o.cause, count: n, hands: split(o.hands), owner: o.owner, kinds: split(o.kinds), cells: split(o.cells), prs: split(o.prs).map(Number).filter(x => Number.isSafeInteger(x) && x > 0), ...(o.by ? { by: o.by } : {}), ...(o.why ? { why: o.why } : {}) }, new Date());
        console.log(o.json ? JSON.stringify(r) : r.line);
      } catch (e) { fail(e, 2); }
    });
  ph.command('resolve').description('run doctor: the cause is gone → resolved row · its RECOVERY closes → the default phase + one retro line')
    .requiredOption('--cause <key>', 'cause key').option('--by <seat>', 'who', 'RUN-DOCTOR').option('--why <text>', 'retro line', '원인 해소').option('--json')
    .action(async (o: { cause: string; by: string; why: string; json?: boolean }) => {
      try { const { l, root } = await ctx(); const line = l.resolveRecovery(root, o.cause, o.by, o.why, new Date()); console.log(o.json ? JSON.stringify({ line }) : line); } catch (e) { fail(e); }
    });

  ph.command('cos-tick').description('COS v4 calibration tick: collect done dry-run jobs → OP card · watch supervisors · submit when due (never runs the sim itself)').option('--json')
    .action(async (o: { json?: boolean }) => {
      try { const { l, root } = await ctx(); const r = l.cosTick(root, new Date()); console.log(o.json ? JSON.stringify({ outcome: 'ok', ...r }) : r.lines.join('\n') || '할 일 없음'); }
      catch (e) { if (o.json) console.log(JSON.stringify({ outcome: 'fail' })); fail(e); }
    });
  ph.command('job').description('the phase-dryrun job (v4 · GATE-DESK `eln job` contract shape · file adapter)')
    .command('run <key>').action(async (key: string) => {
      try { const { l, root } = await ctx(); const r = await l.runDryrunJob(root, key, new Date()); console.log(`phase-dryrun ${key} done · ${r.id} · 최선 ${r.best ?? '-'}`); } catch (e) { fail(e); }
    });
}
