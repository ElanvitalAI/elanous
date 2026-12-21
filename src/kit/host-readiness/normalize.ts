import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { effectiveTags, loadHostTagSchema, matchesSelector } from '../resource-facts/host-tags.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import type { HostSweepResult, SshPort } from './live.js';
import type { ReadinessPolicy } from './index.js';

export type Repair = 'fixed-kit' | 'spot-kit' | 'brain-auth';
export type Apply = (action: Repair, fact: HostFact, missing: string[]) => Promise<boolean>;

export const usesRelay = isSpotFact;

export function brainProbe(h: HostFact): string {
  if (usesRelay(h)) return 'if eln brain relay status --json >/dev/null 2>&1; then echo brain_auth=ok; else echo brain_auth=missing; fi';
  if (h.tags?.includes('brain:grok')) return ''; // The main probe already emits Grok auth and login together.
  // Only a boolean leaves the worker. Other providers in the same store cannot satisfy this check.
  return `if command -v node >/dev/null; then
    if node -e '
      const s=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
      const valid=Object.entries(s.providers||{}).some(([k,p])=>/^openai-codex(:|$)/.test(k)
        && !p.tokens?.refreshToken && !p.tokens?.refresh_token && p.tokens?.accessToken && p.tokens.expiresAt>Date.now()
        && !p.lease?.revokedAt && (!p.lease || p.lease.expiresAt>Date.now()));
      process.exit(valid?0:1)' "$HOME/.elanous/remote-parent-credentials/cli-mirror/auth.json" 2>/dev/null
    then echo brain_auth=ok; else echo brain_auth=missing; fi
  fi`;
}

export function repairs(h: HostFact, r: HostSweepResult, pulled = false): Repair[] {
  if (h.source !== 'ledger' || h.hq || h.state !== 'active' || !h.paid || !h.paidApproved
    || !/^[a-z0-9][a-z0-9._-]*$/i.test(h.host) || !h.tags?.some(t => ['billing:fixed', 'billing:spot', 'billing:ondemand'].includes(t))
    || (pulled ? r.outcome === 'unreachable' : !r.passed?.includes('ssh') || !r.passed.includes('tailnet'))) return [];
  const actions: Repair[] = [];
  if (usesRelay(h) && r.checks.some(c => !c.ok && ['node_modules', 'gate_mirror'].includes(c.id))) actions.push('spot-kit');
  if (r.checks.some(c => !c.ok && ['work_tree', 'repo', 'git_identity', 'gate_runtime'].includes(c.id))) actions.push('fixed-kit');
  if (pulled) return actions; // A lease-bound brain never receives a mirrored login.
  const schema = loadHostTagSchema(), selector = schema.topics['codex-mirror']?.select;
  // The same role authorization as periodic mirror push, including newly enrolled workers.
  if (selector && r.brainAuth === 'missing' && matchesSelector({
    host: h.host, state: h.state, registryHealth: h.registryHealth ?? 'ready', tags: effectiveTags(h.tags, h.roles, schema),
  }, selector + ' health:ready|health:onboarding|health:degraded', schema)) actions.push('brain-auth');
  return actions;
}

export function liveApply(policy: ReadinessPolicy, ssh: SshPort, toolsHome = homedir()): Apply {
  return async (action, fact, missing) => {
    const host = fact.host;
    if (action === 'spot-kit') {
      const spot = await import('../../res-graphs/spot-workers.js');
      return (await spot.catchupStep(spot.liveDeps(), host)).status === 0;
    }
    if (action === 'brain-auth') {
      if ((await import('../compute-grant/spot-hq.js')).gatewayHost(host)) return false;
      if (usesRelay(fact)) {
        const spot = await import('../../res-graphs/spot-workers.js');
        const kit = spot.liveDeps().relay;
        return !!kit && (await spot.relayReadiness(kit, host)).relay === 'ok';
      }
      const mirror = await import('../../../graphs/loop-agents/guardian/nodes/codex-mirror.js');
      return mirror.liveDeps().push(host).rc === 0;
    }
    const spot = await import('../../res-graphs/spot-workers.js');
    const identity = spot.loadSpotPolicy().onboard.gitIdentity;
    const script = ['set -e', 'export PATH="$HOME/.bun/bin:$PATH"'];
    if (missing.includes('gate_runtime')) for (const file of policy.gateRuntimeFiles) {
      // Only the policy-listed seat tools are portable. Never copy an HQ runtime binary.
      if (!file.startsWith(DEFAULT_SEAT_STATE_SEGMENTS.join('/') + '/')) continue;
      let data: string;
      try { data = readFileSync(join(toolsHome, file)).toString('base64'); }
      catch { continue; } // Verify each missing tool on the second probe, even when the HQ lacks a source.
      script.push(`f="$HOME/${file}"
if [ ! -e "$f" ]; then
  mkdir -p "$(dirname "$f")"
  tmp=$(mktemp "$f.XXXXXX")
  echo '${data}' | base64 -d > "$tmp" && chmod 755 "$tmp" && ln "$tmp" "$f"
  rm -f "$tmp"
fi`);
    }
    if (identity && missing.includes('git_identity')) {
      for (const [key, value] of Object.entries(identity))
        script.push(`[ -n "$(git config --global user.${key})" ] || git config --global user.${key} '${value}'`);
    }
    if (missing.includes('repo') || missing.includes('work_tree')) {
      const { loadFleetConductorPolicy } = await import('../fleet-conductor/graph-nodes.js');
      const { fleetCheckoutScript, remoteHomePath } = await import('../fleet-conductor/index.js');
      const fleet = loadFleetConductorPolicy();
      // Install where the readiness probe actually looks. Leave existing trees untouched.
      const remoteRepo = '~/' + policy.repoPaths[0]!;
      const target = remoteHomePath(remoteRepo);
      script.push(`if [ ! -e ${target} ]; then`, `mkdir -p "$(dirname ${target})"`,
        fleetCheckoutScript({ ...fleet, placement: { ...fleet.placement, remoteRepo } }),
        'bun install --frozen-lockfile', 'fi');
    }
    return (await ssh(host, script.join('\n'), policy.sweep.probeTimeoutS * 1000)).status === 0;
  };
}
