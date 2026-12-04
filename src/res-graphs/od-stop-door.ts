// OD-STOP-ONE-DOOR (대표 12-04 07:15 step-down · 08:01 incident: a RES lease end stopped aws2, which the step-down keeps until its
// KPI gate) — while the guardian's approved step-down runs, it is the ONE door for stopping an on-demand worker.
//
// S: three graphs could stop a paid VM: the step-down (KPI-gated · 대표 approved), the RES burst lease drain (lease end) and the
//    vm-roster idle stop. 08:01 the lease drain stopped aws2 an hour into a plan that keeps it until step 1.
// C: the step-down ledger (<RES graph-state>/spot-workers/stepdown.json) already names what it is draining and what it stopped.
// Q: how do the other stop paths defer to the plan without a second list of «hosts to keep»?
// A: this pure check over that ledger. While the plan runs (ledger present · the HQ not home yet), a host the plan has not taken
//    (not draining · not stopped by it) is held: the lease ends (released, no cloud call) and the roster raises instead of stopping.
// 세 얼굴: 관측 = the receipt `lease-end-held` / roster result `held-by-stepdown` · 판단 근거 = the step-down ledger ⊕ facts.phase ·
//          수복과 인계 = the step-down itself stops the host when its KPI gate opens; a person can still stop it by hand (cloud-vm.sh).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Ledger { step?: number; draining?: Record<string, unknown>; stopped?: Array<{ host?: string }> }

/** Pure: why `host` must not be stopped by another path now · null = that path may stop it. */
export function stepdownHold(ledger: Ledger | null, phase: string | null | undefined, host: string): string | null {
  if (!ledger || phase === 'hq_local') return null;
  if (ledger.draining && Object.prototype.hasOwnProperty.call(ledger.draining, host)) return null;
  if ((ledger.stopped ?? []).some(s => s.host === host)) return null;
  return `kept by the guardian step-down (step ${ledger.step ?? '?'}) — on-demand stops go through its KPI gate`;
}

const readJson = <T>(p: string): T | null => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : null; } catch { return null; } };

/** Live: the same check over `<resRoot>/spot-workers/{stepdown,facts}.json` (resRoot = <seat-state>/RES/graph-state). */
export function liveStepdownHold(resRoot: string, host: string): string | null {
  const dir = join(resRoot, 'spot-workers');
  return stepdownHold(readJson<Ledger>(join(dir, 'stepdown.json')), readJson<{ phase?: string | null }>(join(dir, 'facts.json'))?.phase ?? null, host);
}
