// SIM-WORLD guardian · GUARDIAN-HAND-SLA-ENV (0.4.5 P1 · 11-28 03:0x #199671 42m · #199748 32m):
// Synthetic 3 env reasons (TOOL_DENIED · PROVIDER_ERROR · APPROVAL_PENDING) × direct guardian fact close + SLA handoff to
// awake owner TC via hand-routes.yaml loopHands, plus #199671 / #199748 live shapes closed within 10 min with 0 OP beacon cards.
// Supports both `legacy` (direct reconcileGuardianEnvHands) and `graph` (full real runResidentPulse).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { accountEntries, annotateRoutes, type FuelRoutes, type UsageAccount } from '../../../guardian-agent/fuel.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { credentialEntries, type CredentialIn } from '../../../guardian-agent/keys.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { hostEntries } from '../../../guardian-agent/world.js';
import { BUILTIN_HAND_ROUTES_FILE, readHandRoutes, reconcileGuardianEnvHands, type GuardianApprovalFact, type GuardianEnvHandsReport } from '../../../kit/mail-route/index.js';
import { handClosedOn, readHandMail } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const between = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

const envMail = (
  block: string,
  reason: 'TOOL_DENIED' | 'PROVIDER_ERROR' | 'APPROVAL_PENDING',
  seat: string,
  body: string,
  extraRefs: readonly string[] = [],
) => ({
  from: seat,
  to: 'GUARDIAN',
  kind: 'request' as const,
  intent: 'decision' as const,
  needsAck: true,
  correlationId: block,
  refs: [`block:${block}`, `seat:${seat}`, `reason:${reason}`, ...extraRefs],
  body,
});

const setCreatedAt = (store: MsgStore, id: number, atMs: number): void => {
  store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(new Date(atMs).toISOString(), id);
};

export const envHandSlaScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRD-HAND-SLA-ENV',
    title: 'GUARDIAN-HAND-SLA-ENV: synthetic 3 env reasons (TOOL_DENIED · PROVIDER_ERROR · APPROVAL_PENDING) close directly from guardian facts or hand off to TC via hand-routes.yaml loopHands within 10 min (#199671/#199748 shapes · 0 OP beacon cards · legacy & graph)',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const engine = ctx.engine === 'graph' ? 'graph' : 'legacy';
      const t0 = Date.UTC(2026, 10, 28, 3, 0, 0);
      const minMs = 60_000;
      const directTickMin = between(ctx.random, 1, 4);
      const slaTickMin = 10; // hand-routes.yaml loopHands.slaMinutes boundary

      const table = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
      if (table.problems.length > 0) return fail('hand-routes-problems', table.problems);

      const dir = join(ctx.universeRoot, `env-hand-sla-${engine}-${ctx.seed}`);
      mkdirSync(dir, { recursive: true });
      const store = new MsgStore(join(dir, 'messages.db'));
      const parentOf = (): string => 'OP';

      const probes: HostProbe[] = [
        { host: 'host-a', reachable: true, load1: 2, ncpu: 16 },
        { host: 'host-b', reachable: true, load1: 1, ncpu: 16 },
      ];
      const usage: UsageAccount[] = [
        { provider: 'codex', account: 'acct-alpha', usedPercent: 100, status: 'ok' },
        { provider: 'codex', account: 'acct-beta', usedPercent: 22, status: 'ok' },
      ];
      const routes: FuelRoutes = {
        accounts: {
          'codex:acct-alpha': { pack: 'openai-codex', routed: false, routable: false, level: 'exhausted' },
          'codex:acct-beta': { pack: 'openai-codex', routed: true, routable: true, level: 'normal' },
        },
        providers: { 'openai-codex': ['acct-beta'] },
      };
      const creds: CredentialIn[] = [
        { provider: 'codex:acct-alpha', connected: true, expiresAt: t0 - minMs, lastRefresh: new Date(t0 - 120 * minMs).toISOString() },
      ];
      const approvals: readonly GuardianApprovalFact[] = [
        { key: 'blk-appr-direct', status: 'approved', ref: 'decision:dec-env-1', detail: 'OP approved bounded execution' },
      ];

      const runStep = (nowMs: number, withFacts: boolean): GuardianEnvHandsReport => {
        const now = new Date(nowMs);
        if (engine === 'legacy') {
          const world = withFacts
            ? [
                ...hostEntries(probes, now.toISOString()),
                ...annotateRoutes(accountEntries({ ts: nowMs, accounts: usage }, nowMs), routes),
                ...credentialEntries(creds, nowMs),
              ]
            : [];
          return reconcileGuardianEnvHands(store, {
            nowMs,
            table,
            parentOf,
            facts: withFacts ? { world, routes, approvals } : { world: [] },
          });
        }

        // graph engine: drive the real guardian resident pulse (runResidentPulse)
        const stateRoot = join(dir, 'guardian-state');
        mkdirSync(stateRoot, { recursive: true });
        resetGuardianDef();
        const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
        const view: GuardianView = { now, probes, procs: new Map([['host-a', []]]), registry: new Map(), ready: null, hands: null };
        const ports: GuardianPorts = {
          memory,
          kill: () => ({ killed: [], skipped: [] }),
          writeRoute: () => {},
          post: () => 0,
          audit: () => {},
        };
        const report = runResidentPulse({
          stateRoot,
          now,
          memory,
          probes: () => (withFacts ? probes : []),
          fuelSnapshot: () => (withFacts ? { ts: nowMs, accounts: usage } : null),
          refreshFuel: () => {},
          credentials: () => (withFacts ? creds : []),
          scanSecrets: () => [],
          supervisors: () => [],
          post: () => 0,
          heavy: () => ({ view, ports, close: () => {} }),
          beat: () => {},
          fuelRoutes: () => (withFacts ? routes : null),
          envHandsStore: () => store,
          approvalFacts: () => (withFacts ? approvals : []),
          handRoutesTable: () => table,
          parentOf: () => parentOf,
        });
        if (!report.envHands) throw new Error('runResidentPulse omitted envHands report');
        return report.envHands;
      };

      try {
        // 1) Synthetic 3 env reasons answerable directly from guardian's own facts (+ #199671 quota live shape)
        const dTool = store.append(envMail('blk-tool-direct', 'TOOL_DENIED', 'WK-01', '[✋ NEED HUMAN · WK-01] codex:acct-alpha oauth credential denied'));
        const dProv199671 = store.append(envMail('blk-199671', 'PROVIDER_ERROR', 'POOL-1', '[✋ NEED HUMAN · POOL-1] #199671 codex 429 quota exhausted'));
        const dAppr = store.append(envMail('blk-appr-direct', 'APPROVAL_PENDING', 'WK-02', '[✋ NEED HUMAN · WK-02] approval pending blk-appr-direct', ['approval:blk-appr-direct']));
        setCreatedAt(store, dTool.id, t0);
        setCreatedAt(store, dProv199671.id, t0);
        setCreatedAt(store, dAppr.id, t0);

        const rDirect = runStep(t0 + directTickMin * minMs, true);

        // 2) Synthetic 3 env reasons unanswerable by guardian (+ #199748 tool-denied live shape) → past 10m SLA handoff to TC
        const hTool199748 = store.append(envMail('blk-199748', 'TOOL_DENIED', 'POOL-2', '[✋ NEED HUMAN · POOL-2] #199748 sandbox write tool denied by policy'));
        const hProv = store.append(envMail('blk-prov-handoff', 'PROVIDER_ERROR', 'WK-03', '[✋ NEED HUMAN · WK-03] external provider 502 error'));
        const hAppr = store.append(envMail('blk-appr-handoff', 'APPROVAL_PENDING', 'WK-04', '[✋ NEED HUMAN · WK-04] external human approval missing'));
        setCreatedAt(store, hTool199748.id, t0);
        setCreatedAt(store, hProv.id, t0);
        setCreatedAt(store, hAppr.id, t0);

        const rHandoff = runStep(t0 + slaTickMin * minMs, false);

        const opMailCount = (store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'OP'").get() as { n: number }).n;
        const directStatuses = [dTool, dProv199671, dAppr].map((m) => handClosedOn(store, readHandMail(store, m.id)!));
        const handoffStatuses = [hTool199748, hProv, hAppr].map((m) => handClosedOn(store, readHandMail(store, m.id)!));
        const maxDirectWait = Math.max(0, ...rDirect.answered.map((a) => a.waitedMin));
        const maxHandoffWait = Math.max(0, ...rHandoff.sla.moved.map((m) => m.waitedMin));

        ctx.recorder.event('guardian:hand-sla-env', {
          engine,
          seed: ctx.seed,
          directTickMin,
          directReasons: rDirect.answered.map((a) => a.reason),
          directFactKinds: rDirect.answered.map((a) => a.factKind),
          handoffReasons: rHandoff.sla.moved.map((m) => m.reason),
          handoffTargets: rHandoff.sla.moved.map((m) => m.to),
          directStatuses,
          handoffStatuses,
          maxDirectWait,
          maxHandoffWait,
          beaconCards: rDirect.beaconCards + rHandoff.beaconCards,
          opMailCount,
        });

        if (rDirect.answered.length !== 3) return fail('direct-count', rDirect);
        if (directStatuses.some((s) => s !== 'resolved')) return fail('direct-not-resolved', directStatuses);
        if (rHandoff.sla.moved.length !== 3) return fail('handoff-count', rHandoff);
        if (rHandoff.sla.moved.some((m) => m.to !== 'TC')) return fail('handoff-not-tc', rHandoff.sla.moved);
        if (handoffStatuses.some((s) => s !== 'escalated')) return fail('handoff-not-escalated', handoffStatuses);
        if (rDirect.beaconCards !== 0 || rHandoff.beaconCards !== 0 || opMailCount !== 0) {
          return fail('op-beacon-nonzero', { direct: rDirect.beaconCards, handoff: rHandoff.beaconCards, opMailCount });
        }
        if (maxDirectWait > 10 || maxHandoffWait > 10) {
          return fail('closed-over-10m', { maxDirectWait, maxHandoffWait });
        }
        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
