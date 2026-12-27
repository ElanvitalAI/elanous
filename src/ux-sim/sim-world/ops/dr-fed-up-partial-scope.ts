// DR-FED-UP-PARTIAL-SCOPE — Enforce federation up scoping during partial DR promotion
import { join } from 'node:path';
import { parseWorkspaceConfig } from '../../../els/workspace-config.js';
import { writeOpFullPromotionApproval, writePartialPromotionScope } from '../../../federation/up-partial-scope.js';
import { isChange, stepLine, type Observed } from '../../../federation/up-plan.js';
import { federationUp } from '../../../federation/up.js';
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
    id: 'DR-FED-UP-PARTIAL-SCOPE',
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

      writePartialPromotionScope(stateRoot, { formerPrimaryHost: 'hq-a', generation: ctx.seed });

      // 1. U1 + C1: dry-run & apply in partial scope without OP approval -> 0 opened, 0 changes, E1 refused with 1-line reason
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
      }, { dryRun: true, stateRoot });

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
      writeOpFullPromotionApproval(stateRoot, { generation: ctx.seed, reason: 'OP approved full failover' });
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
