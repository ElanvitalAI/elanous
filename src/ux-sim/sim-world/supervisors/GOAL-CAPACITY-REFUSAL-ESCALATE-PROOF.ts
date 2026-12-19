// GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF — CAPACITY-REFUSAL-ESCALATE (0.4.20).
// S: 12-16 test-run 58 queued · wait 104 min · userns candidates 0 — the guardian refused the desk's scale-up again and again; each
//    streak raised a GUARDIAN card and rode to the spot fleet as a desk ask, but the spot fleet did not launch (no candidate) and
//    nobody above GUARDIAN heard · when the land refusals were mostly infra-RED the streak still read as «too few hosts».
// Q: after two same-purpose refusals, does a launched spot count as supply (no card) · a spot that did not follow (kept · stale ·
//    unreadable) raise one OP card per purpose per day naming the spot's reason · an infra-RED majority raise one OP card naming
//    infra as the cause · and a grant in between reset the streak?
// REAL path: job-kinds.yaml capacity.refusal_incident (parseRefusalIncidentPolicy) · capacityRefusalStreaks over capacity.jsonl
//   rows (parseCapLedger) · escalateRefusals (gate-desk/live — the call liveGuardianCapacity makes) reading the RES root's
//   spot-workers/decision.json ⊕ kpi-capacity/facts.json · planRefusalEscalation. Fakes: the ledger rows, the two RES files,
//   the raise sink · seeds 1..2 vary the purpose (capability:userns · lane:pregate).
// Literal expectations · no ssh · no LLM · no shadow mode.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseCapLedger, type CapRow } from '../../../kit/gate-desk/capacity.js';
import { escalateRefusals, parseRefusalIncidentPolicy } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const NOW = Date.parse('2026-12-16T03:16:00Z');
const iso = (agoMin: number) => new Date(NOW - agoMin * 60_000).toISOString();

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rp = parseRefusalIncidentPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  if (!rp) return fail('job-kinds.yaml capacity.refusal_incident must parse', null);
  const step = Math.max(1, Math.floor(rp.windowMin / (rp.count + 2)));
  for (const seed of [1, 2]) {
    const tag = seed === 1 ? 'userns' : undefined;
    const lane = seed === 1 ? 'test-run' : 'pregate';
    const purpose = tag ? `capability:${tag}` : `lane:${lane}`;
    // rp.count refusals of the same purpose inside the window (the shipped count), as the ledger writes them
    const ledger = (decisions: readonly ('refused' | 'approved')[]) => parseCapLedger(decisions.flatMap((d, i) => {
      const at = iso((decisions.length - i) * step);
      const id = `req-${seed}-${i}`;
      return [
        JSON.stringify({ v: 1, type: 'request', at, id, kind: 'scale-up', lane, slots: 4, reason: { queued: 58, room: 0 }, ttlMin: 30, expiresAt: iso(-30), ...(tag ? { requiredHostTag: tag } : {}) }),
        JSON.stringify({ v: 1, type: 'response', at, id: `res-${seed}-${i}`, requestId: id, requestKind: 'scale-up', lane, decision: d, grantedSlots: d === 'approved' ? 4 : 0,
          hosts: [], leaseIds: [], costEstKrw: 0, why: d === 'refused' ? `${tag ?? lane} 후보 0` : 'granted' }),
      ];
    }).join('\n'));
    const refused: CapRow[] = ledger(Array.from({ length: rp.count }, () => 'refused' as const));
    const res = (spot: unknown, landTop: unknown) => {
      const dir = mkdtempSync(join(ctx.universeRoot, `seed-${seed}-res-`));
      if (spot !== undefined) { mkdirSync(join(dir, 'spot-workers'), { recursive: true }); writeFileSync(join(dir, 'spot-workers', 'decision.json'), JSON.stringify(spot)); }
      if (landTop !== undefined) { mkdirSync(join(dir, 'kpi-capacity'), { recursive: true }); writeFileSync(join(dir, 'kpi-capacity', 'facts.json'), JSON.stringify({ land: { top: landTop } })); }
      return dir;
    };
    const run = (rows: readonly CapRow[], dir: string) => { const raised: { key: string; owner: string; detail: string }[] = [];
      const plan = escalateRefusals(rows, NOW, rp, dir, (key, owner, detail) => raised.push({ key, owner, detail })); return { plan, raised }; };
    const otherRed = [{ cls: 'test', n: 5 }, { cls: 'infra', n: 1 }];

    // ① the spot fleet launched inside the window → supplied, no card
    let r = run(refused, res({ ts: iso(2), choice: 'launch', decidedBy: 'jev', why: 'desk ask' }, otherRed));
    if (JSON.stringify(r.plan.map(p => p.verdict)) !== '["supplied"]' || r.raised.length) return fail(`seed ${seed}: a launch is the supply`, r);

    // ② the 12-16 shape: the spot fleet kept (no candidate) → one OP card for the purpose, naming the spot's reason
    r = run(refused, res({ ts: iso(2), choice: 'keep', decidedBy: 'no-candidate', why: `no ${tag ?? lane} image` }, otherRed));
    if (r.raised.length !== 1 || r.raised[0]!.owner !== 'OP' || !r.raised[0]!.key.startsWith(`capacity-refusal-supply-failed:${purpose}:`)
      || !r.raised[0]!.detail.includes('no-candidate') || !r.raised[0]!.detail.includes(`${rp.count}회 연속 거절`))
      return fail(`seed ${seed}: a spot that did not follow is one OP card naming it`, r.raised);

    // ③ a launch older than the window, or no decision file at all, is no supply either
    for (const spot of [{ ts: iso(rp.windowMin + 5), choice: 'launch' }, undefined]) {
      r = run(refused, res(spot, otherRed));
      if (r.raised.length !== 1 || r.plan[0]!.verdict !== 'supply-failed' || !/stale|unreadable/u.test(r.raised[0]!.detail))
        return fail(`seed ${seed}: a stale or missing spot decision is not a supply`, r.raised);
    }

    // ④ infra-RED is the majority of land refusals → one OP card naming infra as the cause (even with a launch on file)
    r = run(refused, res({ ts: iso(2), choice: 'launch' }, [{ cls: 'infra', n: 6 }, { cls: 'test', n: 2 }]));
    if (r.raised.length !== 1 || r.plan[0]!.verdict !== 'infra-red' || !r.raised[0]!.key.startsWith('capacity-refusal-infra-red:') || !r.raised[0]!.detail.includes('infra-RED 6'))
      return fail(`seed ${seed}: an infra-RED majority is the first-class cause`, r);

    // ⑤ a grant between the refusals resets the streak → no verdict at all
    const reset = ledger([...Array.from({ length: rp.count - 1 }, () => 'refused' as const), 'approved', ...Array.from({ length: rp.count - 1 }, () => 'refused' as const)]);
    r = run(reset, res(undefined, otherRed));
    if (r.plan.length || r.raised.length) return fail(`seed ${seed}: a grant resets the purpose's streak`, r.plan);
    ctx.recorder.event(`capacity-refusal-escalate-seed-${seed}`, { purpose, count: rp.count, windowMin: rp.windowMin });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF',
    title: '증설 거절 연속 → 스팟 공급 확인 · 공급이 안 따르면 OP 카드(스팟 사유) · infra-RED 다수면 원인 = infra 로 OP 카드 · 승인 사이면 연속 리셋',
    run: scene,
  },
];
