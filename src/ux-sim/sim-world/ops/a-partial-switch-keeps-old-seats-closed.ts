// Rehearse the product heartbeat and federation entry in an isolated two-HQ universe.
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseWorkspaceConfig } from '../../../els/workspace-config.js';
import { writeOpFullPromotionApproval, readPartialPromotionScope, partialPromotionStatePath } from '../../../federation/up-partial-scope.js';
import { isChange, stepLine, type Observed } from '../../../federation/up-plan.js';
import { federationUp } from '../../../federation/up.js';
import { hqHeartbeat, hqArbiterCheck } from '../../../hq/hq.js';
import { sha, serializeLease, type LeaseStore } from '../../../hq/lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FEDERATION_YAML = `version: 1
root: /hq
hosts:
  hq-a: { ssh: hq-a }
  hq-b: { ssh: hq-b }
services:
  els: { launchd: dev.elanous.els }
loops:
  guardian: { space: SUP }
seats:
  OP: { runtime: eln, provider: openai-codex, model: terra }
  TC: { runtime: codex, profile: seat }
spaces:
  OP: { coordinator: OP, seats: [TC] }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'A-PARTIAL-SWITCH-KEEPS-OLD-SEATS-CLOSED',
    title: 'Enforce federation up scoping during partial DR promotion',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, `state-s${ctx.seed}`);
      const parsed = parseWorkspaceConfig(FEDERATION_YAML, join(ctx.universeRoot, 'federation.yaml'), ctx.universeRoot);
      if (parsed.errors.length > 0 || !parsed.config) {
        return simWorldFailure('invalid-federation-yaml', parsed.errors.join('; '));
      }
      const config = parsed.config;

      const observedLivePrimary: Observed = {
        localHost: 'hq-b',
        services: { els: { up: true } },
        tickDriver: true,
        loops: { guardian: { registered: true, state: 'alive', ageMin: 1, names: ['GUARDIAN'] } },
        workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'SUP' }],
        panes: [
          { host: 'hq-a', workspace: 'OP', tab: 't1', pane: 'p1', seat: 'OP', state: 'working' },
          { host: 'hq-a', workspace: 'SUP', tab: 't2', pane: 'p2', seat: null, state: 'working', command: ['bun', 'x', 'loop', 'view', 'guardian'] },
        ],
      };

      let raw: string | null = serializeLease({ holder: 'hq-a', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 });
      const store: LeaseStore = { read: () => ({ now: 200, raw }), cas: (expected, next) => { if (sha(expected) !== sha(raw)) return false; raw = next; return true; } };
      let promotions = 0;
      const deps = (host: string) => ({ config: { hostName: host, standby: 'hq-b', arbiter: 'arbiter', autoPromote: { enabled: true, streak: 1 } }, store,
        hostPath: join(ctx.universeRoot, `host-${host}`), localPath: join(ctx.universeRoot, `local-${host}`),
        promotionMarkerDir: join(ctx.universeRoot, `markers-${host}`), stateRoot,
        now: () => 200, log: (() => {}) as never,
        probe: { ping: () => false, health: () => false },
        promote: (h: string, apply: boolean) => { promotions++; if (!readPartialPromotionScope(stateRoot).partialPromotion) throw new Error('scope missing before runbook'); return { ok: true, host: h, apply, lines: [] }; },
      });
      hqHeartbeat(deps('hq-b'));
      const switched = hqArbiterCheck(deps('arbiter'));
      if (!switched.promoted) return simWorldFailure('switch-failed', JSON.stringify(switched));
      const promoted = hqHeartbeat(deps('hq-b'));
      hqHeartbeat(deps('hq-b'));
      if (!('partialPromotion' in promoted) || !promoted.partialPromotion?.ok || promotions !== 1) return simWorldFailure('promotion-failed', JSON.stringify(promoted));
      hqHeartbeat(deps('hq-a'));

      // Also exercise the former holder's product entry in the shared stand-in universe.
      let oldOpened = 0;
      await federationUp(config, {
        observe: async () => ({ ...observedLivePrimary, localHost: 'hq-a' }),
        registerLoop: async () => null, openLoopView: async () => { oldOpened++; return null; },
        openSeat: async () => { oldOpened++; return null; }, moveTab: async () => null,
        closePane: async () => null, closeSpace: async () => null, print: () => {}, pause: async () => {},
      }, { stateRoot });
      if (oldOpened) return simWorldFailure('old-holder-opened', String(oldOpened));

      // U1 + C1: apply in partial scope without OP approval opens no seats or views.
      const partialOpenedSeats: string[] = [];
      const partialOpenedViews: string[] = [];
      const partialLines: string[] = [];
      const partialDry = await federationUp(config, {
        observe: async () => observedLivePrimary,
        registerLoop: async () => null,
        openLoopView: async (agent) => { partialOpenedViews.push(agent); return null; },
        openSeat: async (step) => { partialOpenedSeats.push(step.seat); return null; },
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: (line) => partialLines.push(line),
        pause: async () => {},
      }, { stateRoot });

      if (partialDry.exitCode !== 0 || partialDry.steps.filter(isChange).length !== 0) {
        return simWorldFailure('partial-dry-run-changed', `expected 0 changes, got ${partialDry.steps.filter(isChange).length}`);
      }
      if (partialOpenedSeats.length !== 0 || partialOpenedViews.length !== 0) {
        return simWorldFailure('partial-opened-slots', `opened seats=${partialOpenedSeats.join(',')} views=${partialOpenedViews.join(',')}`);
      }
      const renderedPartial = partialDry.steps.map(stepLine);
      if (!renderedPartial.includes('! refused OP (eln · local) in OP — alive on former primary hq-a')) {
        return simWorldFailure('e1-refusal-missing', renderedPartial.join(' | '));
      }
      if (!renderedPartial.includes('· skip TC (codex · local) in OP — partial promotion scope (OP approval required)')) {
        return simWorldFailure('c1-partial-skip-missing', renderedPartial.join(' | '));
      }

      // 2. C1 + E1: OP approval unlocks TC (not live on hq-a), while OP (still live on hq-a) stays refused
      writeOpFullPromotionApproval(stateRoot, { generation: 2, reason: 'OP approved full failover' });
      const approvedOpenedSeats: string[] = [];
      const approvedRes = await federationUp(config, {
        observe: async () => observedLivePrimary,
        registerLoop: async () => null,
        openLoopView: async () => null,
        openSeat: async (step) => { approvedOpenedSeats.push(step.seat); return null; },
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: () => {},
        pause: async () => {},
      }, { stateRoot });

      if (approvedRes.exitCode !== 0 || approvedOpenedSeats.join(',') !== 'TC') {
        return simWorldFailure('op-approval-scope-mismatch', `expected opened=TC, got=${approvedOpenedSeats.join(',')}`);
      }

      // Once the former holder receives a newer lease, this switch's scope no longer applies.
      raw = serializeLease({ holder: 'hq-a', generation: 3, acquiredAt: 200, renewedAt: 200, ttlSeconds: 1500 });
      hqHeartbeat(deps('hq-a'));
      if (readPartialPromotionScope(stateRoot).partialPromotion) return simWorldFailure('handback-still-scoped', 'former holder scope not cleared');

      // Damaged scope remains closed, even in the presence of approval.
      mkdirSync(join(stateRoot, 'federation'), { recursive: true });
      writeFileSync(partialPromotionStatePath(stateRoot), '{broken');
      if (!readPartialPromotionScope(stateRoot).partialPromotion || readPartialPromotionScope(stateRoot).fullPromotionApproved)
        return simWorldFailure('damaged-scope-open', 'corrupt scope was not fail-closed');

      // A scope write error aborts before the runbook, and is reported.
      const badRoot = join(ctx.universeRoot, 'unwritable');
      mkdirSync(badRoot, { recursive: true });
      writeFileSync(join(badRoot, 'federation'), 'not a directory');
      raw = serializeLease({ holder: 'hq-b', generation: 3, acquiredAt: 200, renewedAt: 200, ttlSeconds: 1500, promotedFrom: 'hq-a' });
      const failed = hqHeartbeat({ ...deps('hq-b'), stateRoot: badRoot });
      if (!('partialPromotion' in failed) || !failed.partialPromotion?.failed?.includes('scope unavailable') || promotions !== 1)
        return simWorldFailure('write-failure-not-closed', JSON.stringify(failed));

      ctx.recorder.event('simkit.metric', {
        tasks: 3,
        completed: 3,
        hints: 0,
        calls: 2,
        costUsd: 0,
        timeMs: 1,
      });

      return {
        ok: true,
        summary: `partial-scope=0-opened · e1-refused=OP · op-approved-opened=${approvedOpenedSeats.join(',')}`,
      };
    },
  },
];
