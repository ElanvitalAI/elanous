import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runGuardianHostLoadShedTick } from '../../../kit/elan-organ/guardian-host-load-shed.js';
import { activeHolds } from '../../../kit/res-organs/index.js';
import type { SimWorldScenario } from '../types.js';

const guardianYaml = parse(readFileSync('graphs/loop-agents/guardian/agent.yaml', 'utf8')) as {
  policies?: { host_load_per_cpu_max?: number };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-ORGANS-FOUR-LOAD-SHED',
  title: 'An overloaded host fires host-load-shed within one tick',
  async run(ctx) {
    const root = join(ctx.universeRoot, `guardian-load-shed-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const actionsPath = join(root, 'actions.jsonl');
    const receiptsPath = join(root, 'fire-receipts.jsonl');
    writeFileSync(actionsPath, '');
    writeFileSync(receiptsPath, '');

    const nowMs = Date.UTC(2026, 11, 8, 8, 0, 0) + ctx.seed * 60_000;
    const maxLoadPerCpu = guardianYaml.policies?.host_load_per_cpu_max ?? 1.0;
    const hotHost = `sim-hot-${ctx.seed}`;
    const coolHost = `sim-cool-${ctx.seed}`;

    const tick = runGuardianHostLoadShedTick(
      {
        hosts: [
          { host: hotHost, load1: 8 + ctx.seed, ncpu: 8, reachable: true },
          { host: coolHost, load1: 4, ncpu: 8, reachable: true },
        ],
        nowMs,
        maxLoadPerCpu,
        holdMin: 15,
        resRoot: root,
      },
      {
        recordAction: (entry) => { appendFileSync(actionsPath, `${JSON.stringify(entry)}\n`); },
        recordReceipt: (entry) => { appendFileSync(receiptsPath, `${JSON.stringify(entry)}\n`); },
      },
    );

    const actions = readFileSync(actionsPath, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { action: string; target: string; ok: boolean; ratio: number });
    const receipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { action: string; target: string; ok: boolean; cause: string });
    const heldHot = activeHolds(root, nowMs).has(hotHost);
    const heldCool = activeHolds(root, nowMs).has(coolHost);

    const observed = {
      shedHosts: tick.shedHosts,
      failures: tick.failures,
      actions: actions.map((a) => [a.action, a.target, a.ok]),
      receipts: receipts.map((r) => [r.action, r.target, r.cause, r.ok]),
      heldHot,
      heldCool,
    };
    ctx.recorder.event('guardian.host-load-shed', { synthetic: true, observed });

    const ok = tick.failures.length === 0
      && tick.shedHosts.length === 1 && tick.shedHosts[0] === hotHost
      && actions.length === 1 && actions[0]?.action === 'host-load-shed' && actions[0]?.target === hotHost && actions[0]?.ok === true
      && receipts.length === 1 && receipts[0]?.action === 'host-load-shed' && receipts[0]?.target === hotHost && receipts[0]?.ok === true
      && heldHot && !heldCool;

    return ok
      ? { ok: true }
      : { ok: false, reason: 'host-load-shed tick did not emit expected action record and fire-receipt', diff: JSON.stringify(observed) };
  },
}];
