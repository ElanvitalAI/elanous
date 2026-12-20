// HETERO-BODY-DOOR-GROK-SUBAGENT (0.4.21 P0 · CEO 12-20 04:5x «이종 연합»).
// S: hetero-body doors were codex · claude · agy · claude-acp · child-harness · elanous — copilot-goal.yaml's grok row had no door and
//    a subagent (a capsule inside the tab) had none at all, so `handler:body` refused both («has no door»).
// Q: through the shipped contract, body rows and the real handler, does a `body: grok` node and a `body: subagent` node each finish
//    with the same receipt fields and a ready handoff@1 — and does grok honour its usage cap (an exhausted weekly window is not opened:
//    rate-limit → the next body by fit)?
// REAL path: loadHeteroBodyContract (doors) · loadBodyHandlerPolicy (copilot-goal.yaml bodies) · createBodyHandler · capGuardedMissionDoor ·
//   verifyHandoffManifest. Fakes: the bodies' own processes (each writes one file ⊕ its envelope in the node's folder) and the grok quota.
// No ssh · no LLM · no shadow mode.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capGuardedMissionDoor, createBodyHandler, mixBodyFallback, type BodyDoor } from '../../../graph-runner/body-handler.js';
import type { InProcessHandlerResult } from '../../../graph-runner/in-process-registry.js';
import { loadHeteroBodyContract, parseHandoffReference, verifyHandoffManifest, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const maker = (doorsRan: string[]): BodyDoor => async (req) => {
  doorsRan.push(`${req.door}:${req.body}`);
  writeFileSync(join(req.workdir, `${req.body}.md`), `# made by ${req.body}\n`);
  writeFileSync(join(req.workdir, 'body.doc.artifact.json'), JSON.stringify({
    apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: req.body, path: `${req.body}.md`,
    producedBy: { elan: 'sim', template: 'hetero-body-door', role: 'writer' }, version: 1, facts: {},
  }));
  return { ended: 'ok', text: `wrote ${req.body}.md` };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-BODY-DOOR-GROK-SUBAGENT',
  title: 'handler:body 에 grok(mission 문 · 사용량 상한 경유)·subagent 문 — 같은 영수 칸 · handoff@1 ready · 상한이면 다음 몸',
  async run(ctx) {
    const c = loadHeteroBodyContract();
    if (c.doors.grok !== 'mission' || c.doors.subagent !== 'subagent')
      return simWorldFailure(JSON.stringify({ grok: c.doors.grok ?? null, subagent: c.doors.subagent ?? null }), 'the contract gives grok the mission door and subagent its own door');
    const node = async (body: string, quota: 'usable' | 'exhausted') => {
      const doorsRan: string[] = [];
      const make = maker(doorsRan);
      const doors: Record<HeteroDoor, BodyDoor> = { mission: capGuardedMissionDoor(make, (b) => (b === 'grok' ? quota : 'unknown')),
        native: make, acp: make, 'fleet-child-harness': make, subagent: make };
      const handler = createBodyHandler({ doors, installed: () => true, fallbackWeights: () => mixBodyFallback({}) });
      const dir = mkdtempSync(join(ctx.universeRoot, `${body}-${quota}-`));
      const workdir = join(dir, 'work'); mkdirSync(workdir, { recursive: true });
      const r = await handler({ graphId: `sim-${body}`, runId: `sim-${body}-${quota}`, nodeId: `make-${body}`,
        input: { body, ask: 'Write a one-page brief', kind: 'doc', context: { workdir } }, outputs: {} } as never) as InProcessHandlerResult;
      const res = (r.result ?? {}) as Record<string, unknown>;
      const ref = parseHandoffReference(res.handoff_ref);
      const handoff = ref ? verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256) : null;
      rmSync(dir, { recursive: true, force: true });
      return { r, res, doorsRan, tried: ((r.evidence ?? {}) as { tried?: { body: string; ended: string }[] }).tried ?? [], ready: !!handoff?.ok && handoff.outcome === 'ready' };
    };
    const dispatched: string[] = [];
    const full = c.receiptFields.join(',');
    for (const [body, door] of [['grok', 'mission'], ['subagent', 'subagent']] as const) {
      const n = await node(body, 'usable');
      if (n.r.outcome !== 'done' || n.res.body !== body || n.res.door !== door || !n.ready)
        return simWorldFailure(JSON.stringify({ outcome: n.r.outcome, error: n.r.error, body: n.res.body, door: n.res.door, ready: n.ready }), `${body}: done through the ${door} door with a ready handoff`);
      if (n.doorsRan.length !== 1 || n.doorsRan[0] !== `${door}:${body}`)
        return simWorldFailure(JSON.stringify(n.doorsRan), `exactly one dispatch through ${door}:${body}`);
      dispatched.push(...n.doorsRan);
      if (c.receiptFields.filter((f) => f in n.res).join(',') !== full) return simWorldFailure(Object.keys(n.res).join(','), `${body}: the same receipt fields as every body`);
    }
    // grok's weekly window is exhausted → its door is not opened · the node goes to the next body by fit and still finishes
    const capped = await node('grok', 'exhausted');
    if (capped.tried[0]?.body !== 'grok' || capped.tried[0]?.ended !== 'rate-limit' || capped.doorsRan.includes('mission:grok')
      || !capped.ready || capped.r.outcome !== 'done' || capped.res.body === 'grok')
      return simWorldFailure(JSON.stringify({ tried: capped.tried, ran: capped.doorsRan, body: capped.res.body, outcome: capped.r.outcome }), 'an exhausted grok window is not opened — the next body runs the node');
    ctx.recorder.event('hetero-body-door', { grok: 'mission', subagent: 'subagent', cappedNext: capped.res.body, dispatched, fallback: capped.doorsRan });
    return { ok: true };
  },
}];
