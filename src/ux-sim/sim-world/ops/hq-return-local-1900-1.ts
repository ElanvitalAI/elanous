// HQ-RETURN-LOCAL-1900-1 — tailscale status lists both local office HQ/build hosts online.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readResOpsLedger } from '../../../kit/res-ops/actor-ledger.js';
import { checkTailscaleHostsOnline } from '../../../kit/res-ops/host-maint.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-RETURN-LOCAL-1900-1',
    title: 'tailscale status lists local HQ and build hosts online',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hq-return-1900-1-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });

      const targetHosts = DEFAULT_HOSTS.filter((h) => !h.paid && (h.priority === 3 || h.priority === 9)).map((h) => h.host);
      if (targetHosts.length !== 2) {
        return { ok: false, reason: 'unexpected local target host selection', diff: JSON.stringify(targetHosts) };
      }

      const [firstHost, secondHost] = targetHosts as [string, string];
      const offlineJson = JSON.stringify({
        Self: { HostName: secondHost, Online: false },
        Peer: { 'peer-a': { HostName: firstHost, Online: false } },
      });
      const offlineCheck = checkTailscaleHostsOnline(
        { stateRoot: root, actor: 'OP', hosts: targetHosts, nowIso: '2026-12-08T08:50:00Z' },
        { runTailscale: () => ({ status: 0, stdout: offlineJson, stderr: '' }) },
      );

      const onlineJson = JSON.stringify({
        Self: { HostName: secondHost, Online: true },
        Peer: { 'peer-a': { HostName: firstHost, DNSName: `${firstHost}.tailnet.ts.net.`, Online: true } },
      });
      const onlineCheck = checkTailscaleHostsOnline(
        { stateRoot: root, actor: 'OP', hosts: targetHosts, nowIso: '2026-12-08T08:51:00Z' },
        { runTailscale: () => ({ status: 0, stdout: onlineJson, stderr: '' }) },
      );

      const ledgerEntries = readResOpsLedger(root).entries;
      const actual = {
        offlineOk: offlineCheck.ok,
        offlineCount: offlineCheck.offlineHosts.length,
        onlineOk: onlineCheck.ok,
        onlineAction: onlineCheck.action,
        onlineCount: onlineCheck.onlineHosts.length,
        offlineAfterCount: onlineCheck.offlineHosts.length,
        missingAfterCount: onlineCheck.missingHosts.length,
        ledgerStatuses: ledgerEntries.map((e) => e.status),
      };
      const expected = {
        offlineOk: false,
        offlineCount: 2,
        onlineOk: true,
        onlineAction: 'tailscale-online',
        onlineCount: 2,
        offlineAfterCount: 0,
        missingAfterCount: 0,
        ledgerStatuses: ['failed', 'ok'],
      };

      ctx.recorder.event('ops.hq-return-local-1900-1', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 2,
        hints: 0,
        tasks: 2,
        timeMs: 15,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true, reason: 'fake-universe tailscale status lists both target hosts online' }
        : { ok: false, diff: JSON.stringify({ expected, actual }), reason: 'tailscale status online verification mismatch' };
    },
  },
];
