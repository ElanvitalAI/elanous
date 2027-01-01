// CODEX-BRAIN-NEEDS-HOST-LOGIN — real probe and door with isolated host devices.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import { probeHere, type ProbePorts } from '../../../kit/brain-door/probe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-BRAIN-NEEDS-HOST-LOGIN',
  title: 'Codex accounts require fresh host login facts',
  async run(ctx) {
    let now = Date.parse('2026-12-22T00:00:00Z');
    const ledgerPath = join(ctx.universeRoot, 'brain-ledger.jsonl');
    let leased: string | null = null;
    const door = new BrainDoor({ ledgerPath, now: () => now, gradeSteps: () => [],
      append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
      leasedAccount: (h, p) => (h === 'lease-host' && p === 'codex' ? leased : null),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
    const policy = door.policy().policy!;
    const ports = (accounts: string[]): ProbePorts => ({ detect: async () => [{ provider: 'openai-codex', available: true }],
      codexAccounts: () => accounts, ping: async () => null, pingModel: () => null });
    const probe = (host: string, accounts: string[]) => probeHere(door, policy, host, ports(accounts), { ping: false, nowMs: now });
    const ask = (host: string) => door.ask({ role: 'implement', host, candidates: door.candidatesFor('implement').filter(c => c.id === 'terra-team' || c.id === 'terra-third'), quiet: true });
    const baseTerra = door.candidatesFor('implement').find(c => c.id === 'terra-team')!;
    const reviewCandidates = door.candidatesFor('implement').filter(c => c.id === 'terra-team' || c.id === 'terra-third');
    await probe('empty', []);
    await probe('review-host', ['team']);
    const review = door.ask({ role: 'review', host: 'review-host', candidates: reviewCandidates, quiet: true });
    await probe('mirror', ['team', 'third']);
    const empty = ask('empty');
    const mirror = ask('mirror');
    await probe('mirror', ['team']);
    const partial = ask('mirror');
    const multiOnPartial = door.ask({ role: 'implement', host: 'mirror', candidates: [{ ...baseTerra, id: 'terra-multi', accounts: ['team', 'third'] }], quiet: true });
    const starOnPartial = door.ask({ role: 'implement', host: 'mirror', candidates: [{ ...baseTerra, id: 'terra-any', accounts: [] }], quiet: true });
    const probedOnEmpty = door.ask({ role: 'implement', host: 'empty', candidates: [{ ...baseTerra, probed: true }], admit: () => null, quiet: true });
    await probe('mirror', []);
    const removed = ask('mirror');
    const savedNow = now;
    now = savedNow + 1;
    await probeHere(door, policy, 'skew-ok', ports(['team']), { ping: false, nowMs: now });
    now = savedNow + ((policy.clockSkewSec ?? 0) + 1) * 1000;
    await probeHere(door, policy, 'skew-far', ports(['team']), { ping: false, nowMs: now });
    now = savedNow;
    const skewOk = ask('skew-ok');
    const skewFar = ask('skew-far');
    await probe('mirror', ['team', 'third']);
    now += (policy.staleAfterMin + 1) * 60_000;
    const stale = ask('mirror');
    await probe('lease-host', []);
    leased = 'third';
    const leasedImpl = ask('lease-host');
    const leasedRoute = door.forHostRoute('lease-host', 'terra', door.status({ host: 'lease-host' }));
    leased = null;
    const unleasedImpl = ask('lease-host');
    const offered = (x: typeof mirror) => x.ok ? [x.id, ...(x.next ?? [])].sort() : [];
    const reasons = (x: typeof mirror) => x.skipped.map(s => ({ id: s.id, why: s.why }));
    const result = { review: offered(review), reviewReasons: reasons(review), empty: offered(empty), emptyReasons: reasons(empty), mirror: offered(mirror), partial: offered(partial), partialReasons: reasons(partial), multiOnPartial: offered(multiOnPartial), starOnPartial: offered(starOnPartial), probedOnEmpty: offered(probedOnEmpty), removed: offered(removed), removedReasons: reasons(removed), skewOk: offered(skewOk), skewFar: offered(skewFar), stale: offered(stale), staleReasons: reasons(stale), leasedImpl: offered(leasedImpl), leasedRoute: leasedRoute.ok ? leasedRoute.account : null, unleasedImpl: offered(unleasedImpl) };
    ctx.recorder.event('host-login', result);
    const ok = JSON.stringify(result.review) === '["terra-team"]' && result.reviewReasons.some(({ id, why }) => id === 'terra-third' && why.includes('sign-in'))
      && JSON.stringify(result.empty) === '[]' && result.emptyReasons.length === 2 && result.emptyReasons.every(({ why }) => why.includes('sign-in'))
      && JSON.stringify(result.mirror) === '["terra-team","terra-third"]' && JSON.stringify(result.partial) === '["terra-team"]'
      && result.partialReasons.some(({ id, why }) => id === 'terra-third' && why.includes('sign-in'))
      && JSON.stringify(result.multiOnPartial) === '["terra-multi"]'
      && JSON.stringify(result.starOnPartial) === '["terra-any"]'
      && JSON.stringify(result.probedOnEmpty) === '["terra-team"]'
      && JSON.stringify(result.removed) === '[]'
      && result.removedReasons.length === 2
      && JSON.stringify(result.skewOk) === '["terra-team"]'
      && JSON.stringify(result.skewFar) === '[]'
      && JSON.stringify(result.stale) === '[]' && result.staleReasons.length === 2
      && result.staleReasons.every(({ why }) => why.includes('unknown'))
      && JSON.stringify(result.leasedImpl) === '["terra-third"]'
      && result.leasedRoute === 'third'
      && JSON.stringify(result.unleasedImpl) === '[]';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(result) };
  },
}];
