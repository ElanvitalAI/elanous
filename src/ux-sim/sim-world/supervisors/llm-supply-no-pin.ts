// LLM-SUPPLY-NO-PIN (대표 12-07 20:3x «계정 고정이 안 되게 · LLM 공급은 별도 · 가능한 리뷰 브레인을 알아서 찾게끔») — no caller pins an LLM
// account or provider; the brain door picks who can think. The door, its policy (graphs/policies/brain-door.yaml), the codex
// account rotation (oauth/codex-account-rotation) and the caller-pin-ignored log (review-placement) are all real — this scene
// injects the four failure shapes the cell requires and observes the door's answers:
//   ① a capped account is injected  → the door picks a different account on the same provider
//   ② every codex account is out    → the door picks a different provider
//   ③ an expired host is injected   → the door holds that host and refuses there
//   ④ a caller pin is inherited     → it is ignored with a log line
//   ⑤ a literal account pin in a launch path → the ratchet sees it
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, catalogCandidate, type DoorIo } from '../../../kit/brain-door/live.js';
import type { BrainCandidate, DoorFacts } from '../../../kit/brain-door/door.js';
import { placeSelfReview } from '../../../agent-substrate/review-placement.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import { literalAccountPinRatchet } from './llm-supply-no-pin.ratchet.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const T0 = Date.parse('2026-12-07T00:00:00Z');
const GRADE = ['route:gemini-acp', 'route:claude-acp', 'route:grok'];

interface Rig { door: BrainDoor; cards: string[]; clock: { ms: number }; ledger: string }
function rig(ctx: SimWorldScenarioContext, name: string, facts: Partial<Omit<DoorFacts, 'book'>> = {}): Rig {
  const dir = join(ctx.universeRoot, name, 'resource-ledger');
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'events.jsonl');
  const clock = { ms: T0 };
  const cards: string[] = [];
  const io: DoorIo = {
    ledgerPath: ledger,
    now: () => clock.ms,
    buildFacts: () => ({
      usage: facts.usage ?? [],
      caps: facts.caps ?? { 'grok:default': 80 }, defaultCapPct: facts.defaultCapPct ?? 95, pace: facts.pace ?? {},
      ...(facts.veto ? { veto: facts.veto } : {}),
      routerUses: { 'hand-hard': ['terra-default', 'terra-b', 'terra-c'] },
      routerRoutes: {
        'terra-default': { provider: 'codex', accounts: ['default'], model: 'terra-model', cost: 'subscription' },
        'terra-b': { provider: 'codex', accounts: ['acct-b'], model: 'terra-model', cost: 'subscription' },
        'terra-c': { provider: 'codex', accounts: ['acct-c'], model: 'terra-model', cost: 'subscription' },
      },
    }),
    gradeSteps: (g) => (g === 'brain-high' ? GRADE : []),
    append: (fact) => { recordBrainObservation(fact, ledger); },
    card: (_k, _o, detail) => { cards.push(detail); },
  };
  return { door: new BrainDoor(io), cards, clock, ledger };
}

const verdict = (ctx: SimWorldScenarioContext, checks: readonly { reason: string; ok: boolean }[]) => {
  for (const c of checks) ctx.recorder.event('llm-supply-no-pin.check', c);
  const bad = checks.find(c => !c.ok);
  return bad ? { ok: false as const, diff: bad.reason, reason: bad.reason } : { ok: true as const };
};

export const llmSupplyNoPinScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-SUPPLY-NO-PIN',
    title: 'no caller pins a brain — the door picks the account, the provider, holds an expired host, ignores an inherited pin, and the ratchet sees a literal launch pin',
    async run(ctx) {
      const policy = rig(ctx, 'no-pin').door.policy().policy!;
      const checks: Array<{ reason: string; ok: boolean }> = [];

      // ① account cap injected → the door picks a different account on the same provider (codex rotation: default capped, acct-b next).
      {
        const r = rig(ctx, 'cap', { usage: [
          { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
          { provider: 'codex', account: 'acct-b', usedPercent: 30, status: 'ok' },
        ], caps: { 'grok:default': 80, 'codex:default': 100 } });
        const ask = r.door.ask({ role: 'hand-hard', host: 'host-a' });
        checks.push({ reason: 'a capped account did not move the pick to another account', ok: ask.ok && ask.id !== 'terra-default' });
        const ask2 = r.door.ask({ role: 'hand-hard', host: 'host-a', candidates: [catalogCandidate(policy, 'terra-default')!, catalogCandidate(policy, 'luna-team')!] });
        checks.push({ reason: 'a capped account with explicit candidates did not skip the capped route', ok: ask2.ok && ask2.skipped.some(s => s.id === 'terra-default' && s.why.includes('cap')) });
      }

      // ② every codex account out → the door picks a different provider (grade keeps thinking with a non-codex brain).
      {
        const r = rig(ctx, 'all-codex-out', { usage: [
          { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
          { provider: 'codex', account: 'acct-b', usedPercent: 100, status: 'ok' },
          { provider: 'codex', account: 'acct-c', usedPercent: 100, status: 'ok' },
        ], caps: { 'grok:default': 80, 'codex:default': 100, 'codex:acct-b': 100, 'codex:acct-c': 100 } });
        const ask = r.door.ask({ role: 'elan', host: 'host-a' });
        checks.push({ reason: 'every codex account out did not refuse or stay on codex', ok: ask.ok && ask.provider !== 'codex' });
      }

      // ③ expired host injected → the door holds that host and refuses there (BRAIN-DOOR-CLAUDE-QUOTA pattern: sign-in off on host-a).
      {
        const r = rig(ctx, 'expired-host', { usage: [{ provider: 'codex', account: 'default', usedPercent: 30, status: 'ok' }] });
        r.door.signin('host-a', 'agy', false, 'sim');
        const cands = [catalogCandidate(policy, 'gemini-acp')!, catalogCandidate(policy, 'claude-acp')!];
        const ask = r.door.ask({ role: 'elan', host: 'host-a', candidates: cands });
        const fresh = r.door.ask({ role: 'elan', host: 'host-b', candidates: cands });
        checks.push({ reason: 'an expired host did not move the pick off its stale brain', ok: ask.ok && ask.id === 'claude-acp' && ask.skipped.some(s => s.id === 'gemini-acp') });
        checks.push({ reason: 'a healthy host was refused for no reason', ok: fresh.ok && fresh.id === 'gemini-acp' });
      }

      // ④ an inherited caller pin (ELANOUS_CODEX_ACCOUNT) is ignored with a log line (review-placement caller-pin-ignored).
      {
        const r = rig(ctx, 'inherited-pin');
        const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
        const placed = await placeSelfReview({
          localHost: 'host-a', reviewArgv: ['--json'], prArgs: ['1'], env: { NODE_ENV: 'test', ELANOUS_CODEX_ACCOUNT: 'third' } as NodeJS.ProcessEnv,
          policy: { remoteConfigDir: '/tmp', acpLocalSlots: 0 } as never,
          brain: { reviewer: 'claude-acp', decision: { primary: 'claude-acp', order: ['claude-acp'], fallback: [], blocked: {} } } as never,
        }, { now: () => T0, hosts: () => ({ localCap: 1, hosts: [] } as never), log: (event: string, data: Record<string, unknown>) => { logs.push({ event, data }); } } as never);
        void placed;
        const ignored = logs.some(l => l.event === 'caller-pin-ignored');
        checks.push({ reason: 'an inherited pin was ignored without a log line', ok: ignored });
      }

      // ⑤ a literal account pin in a launch path → the ratchet sees it.
      {
        const caught = literalAccountPinRatchet([
          'some-launch-script.sh',
          'scripts/run.sh',
        ], [
          'bun bin/elanous.mjs start',
          'export ELANOUS_CODEX_ACCOUNT=\'third\'',
        ]);
        checks.push({ reason: 'a literal launch pin was not detected', ok: caught.some(c => c.path.includes('run.sh') && c.line.includes('ELANOUS_CODEX_ACCOUNT')) });
      }

      return verdict(ctx, checks);
    },
  },
];

export const simWorldScenarios = llmSupplyNoPinScenarios;
