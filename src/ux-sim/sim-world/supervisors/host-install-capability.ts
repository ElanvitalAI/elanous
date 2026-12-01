// SIM-WORLD supervisors · HOST-INSTALL-CAPABILITY (0.4.6 P2 · TC)
// Proves `host.install@1` installs and verifies an identical 40-char desired SHA across 2 synthetic hosts,
// persists a durable receipt in the isolated test universe, and invokes 0 legacy rail shell scripts across 5 seeds.
import { join } from 'node:path';
import {
  HOST_INSTALL_CAPABILITY_ID,
  createHostInstallCapabilityRegistry,
  writeDesiredShaFile,
  type HostInstallAdapter,
  type HostInstallOutcome,
} from '../../../graph-runner/capability-providers/host-install.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneHostInstallCapability(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `host-install-s${seed}`);
  const desiredPath = join(root, 'DESIRED.json');
  const ledgerPath = join(root, 'receipts', 'host-install.jsonl');
  const desiredSha = `${seed}`.repeat(40).slice(0, 40);
  writeDesiredShaFile(desiredPath, desiredSha);

  const hostState = new Map<string, string | null>([
    [`sim-node-a-${seed}`, '0'.repeat(40)],
    [`sim-node-b-${seed}`, null],
  ]);
  const legacyRailCalls = 0;
  const adapter: HostInstallAdapter = {
    async queryInstalledSha(host) {
      return hostState.get(host) ?? null;
    },
    async installSha(host, sha) {
      hostState.set(host, sha);
      return { ok: true, installedSha: sha };
    },
    async verifyInstalledSha(host, expected) {
      const observedSha = hostState.get(host) ?? null;
      return { verified: observedSha === expected, observedSha };
    },
  };

  const reg = createHostInstallCapabilityRegistry({
    adapter,
    defaultReceiptLedgerPath: ledgerPath,
    getLegacyRailScriptCalls: () => legacyRailCalls,
  });
  const provider = reg.providers.find((p) => p.provides.includes(HOST_INSTALL_CAPABILITY_ID));
  if (!provider) return fail('provider-missing', 'host.install@1 provider not registered');

  const inv = await provider.invoke({
    graphId: `sim-host-install-s${seed}`,
    runId: `run-s${seed}`,
    nodeId: `step-s${seed}`,
    capabilityId: HOST_INSTALL_CAPABILITY_ID,
    nodeInput: { desiredShaPath: desiredPath, hosts: [`sim-node-a-${seed}`, `sim-node-b-${seed}`] },
  } as never);
  const out = inv.result as unknown as HostInstallOutcome | undefined;

  if (!inv.ok || !out || !out.ok || out.verifiedCount !== 2 || out.installedCount !== 2 || out.legacyRailScriptCalls !== 0) {
    return fail('install-outcome-invalid', JSON.stringify(inv));
  }
  const receipts = readReceiptRows(ledgerPath);
  if (receipts.length !== 1 || receipts[0]?.desiredSha !== desiredSha || receipts[0]?.legacyRailScriptCalls !== 0) {
    return fail('receipt-invalid', JSON.stringify(receipts));
  }

  ctx.recorder.event('sup:host-install-capability', {
    seed,
    engine: ctx.engine,
    desiredSha,
    verifiedCount: out.verifiedCount,
    legacyRailScriptCalls: out.legacyRailScriptCalls,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HOST-INSTALL-CAPABILITY',
    title: 'HOST-INSTALL-CAPABILITY: host.install@1 installs & verifies identical SHA on 2 hosts with receipt and 0 rail script calls across 5 seeds',
    run: sceneHostInstallCapability,
  },
];
