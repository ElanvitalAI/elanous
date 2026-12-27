// TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-C1 — Guardian and rail restart train serve only through drain paths.
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { requestTrainRestart } from '../../../kit/train-stall/live.js';
import { parsePlaybook } from '../../../kit/homeostasis/playbook.js';
import { createUpgradeWatch, parseServeUpgradePolicy, type InstallProbe } from '../../../kit/serve-upgrade-watch/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const forbidden = /land[- ]train[- ]serve|kickstart/iu;
const directTrainServe = /land[- ]train[- ]serve/iu;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-C1',
    title: "Guardian and rail restart train serve only through drain paths",
    async run(ctx) {
      const guardianText = ctx.readProduct('graphs/loop-agents/guardian/homeostasis/service-restart.yaml');
      const guardian = parsePlaybook(guardianText);
      if (!guardian.pb || guardian.errors.length) return simWorldFailure(`guardian playbook did not parse: ${guardian.errors.join('; ')}`);
      const guardianDoors = guardian.pb.nodes.flatMap(node => node.doors).map(argv => argv.join(' '));
      const guardianDirect = guardianDoors.find(door => forbidden.test(door));
      if (guardianDirect) return simWorldFailure(`guardian prescription exposes direct restart door: ${guardianDirect}`);

      // The real TRAIN-MANAGER recovery door records a drain request; it never starts the serve process.
      const stateRoot = join(ctx.universeRoot, 'guardian');
      mkdirSync(stateRoot, { recursive: true });
      requestTrainRestart(stateRoot, new Date('2026-12-26T00:00:00.000Z'));
      const trainRows = readFileSync(join(stateRoot, 'land-graph', 'train.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
      const guardianDrain = trainRows.some(row => row.event === 'train.stall-restart-request' && row.by === 'TRAIN-MANAGER');
      if (!guardianDrain || trainRows.some(row => typeof row.argv === 'string' && forbidden.test(row.argv))) {
        return simWorldFailure(`guardian did not use the drain request path: ${JSON.stringify(trainRows)}`);
      }
      ctx.recorder.event('guardian.prescription.drain-only', { direct: guardianDirect ?? null, request: guardianDrain });

      // The real rail upgrade watch asks the running serve to drain and exit; KeepAlive starts the successor.
      const railPolicyText = ctx.readProduct('graphs/policies/rail-canary.yaml');
      const railPolicy = parseYaml(railPolicyText) as { rollback?: { restart?: Array<{ cmd?: unknown[] }> } };
      const railCommands = (railPolicy.rollback?.restart ?? []).map(row => (row.cmd ?? []).map(String).join(' '));
      const railDirect = railCommands.find(command => directTrainServe.test(command));
      if (railDirect) return simWorldFailure(`rail exposes direct land-train-serve kickstart: ${railDirect}`);

      const servePolicy = parseServeUpgradePolicy(ctx.readProduct('graphs/policies/serve-upgrade-watch.yaml'));
      const events: Array<Record<string, unknown>> = [];
      let now = 30_000;
      const probe: InstallProbe = {
        running: { id: 'old@aaaaaaaaaaaa', versionDir: 'old' },
        installed: () => ({ id: 'new@bbbbbbbbbbbb', versionDir: 'new', swappedAt: 0 }),
      };
      const watch = createUpgradeWatch({ service: 'land-train-serve', probe, policy: servePolicy, eventPrefix: 'train', now: () => now, ledger: event => events.push(event) });
      const pending = watch.pending();
      now = 31_000;
      watch.restart();
      const railDrained = pending?.from === 'old@aaaaaaaaaaaa' && pending.to === 'new@bbbbbbbbbbbb'
        && events.some(event => event.event === 'train.upgrade-drain')
        && events.some(event => event.event === 'train.upgrade-restart' && event.exitCode === 75)
        && events.every(event => typeof event.line !== 'string' || !directTrainServe.test(event.line));
      if (!railDrained) return simWorldFailure(`rail did not use the drain handoff: ${JSON.stringify({ pending, events })}`);
      ctx.recorder.event('rail.train-serve.drain-only', { commands: railCommands, pending, events });
      return { ok: true };
    },
  },
];
