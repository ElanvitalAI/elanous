import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_LEASE_REMOTE_DIR, nativeCopyUse } from '../../secret/codex-cli-mirror.js';
import { findActiveLease, leaseTargetKey, readLeaseRecords, secretLeaseStorePath } from '../../secret/lease-store.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { effectiveTags, loadHostTagSchema, matchesSelector } from '../resource-facts/host-tags.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import type { HostSweepResult, SshPort } from './live.js';
import { checkoutScript, type ReadinessPolicy } from './index.js';
import { refreshMainCopy } from './main-copy.js';
import { isWindowsHost } from './windows.js';

export type Repair = 'main-copy' | 'fixed-kit' | 'spot-kit' | 'brain-auth' | 'brain-copy-cleanup';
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
  if (h.source !== 'ledger' || h.hq || h.state !== 'active'
    || !/^[a-z0-9][a-z0-9._-]*$/i.test(h.host) || isWindowsHost(h.tags)
    || (pulled ? r.outcome === 'unreachable' : !r.passed?.includes('ssh') || !r.passed.includes('tailnet'))) return [];
  const state = h.state;
  const actions: Repair[] = [];
  const schema = loadHostTagSchema(), selector = schema.topics['codex-mirror']?.select;
  const selectable = {
    host: h.host, state: h.state, registryHealth: h.registryHealth ?? 'ready', tags: effectiveTags(h.tags ?? [], h.roles, schema),
  };
  const givenLogin = (query: string) => !!selector && matchesSelector(selectable, selector + query, schema);
  // Only a worker HQ gives its login to. A person's laptop in the ledger keeps its own file, whatever is on it.
  if (givenLogin('') && !usesRelay(h) && r.brainCopyWatch && !r.brainCopyUsed && !r.mirrorFailure && r.brainAuth === 'ok'
    && r.passed?.includes('codex_mirror') && r.passed?.includes('brain_login')) {
    actions.push('brain-copy-cleanup');
  }
  if (!h.paid || !h.paidApproved || !h.tags?.some(t => ['billing:fixed', 'billing:spot', 'billing:ondemand'].includes(t))) return actions;
  if (r.mainOld) actions.push('main-copy');
  if (usesRelay(h) && (r.checks.some(c => !c.ok && ['node_modules', 'gate_mirror'].includes(c.id))
    || ['data_disk', 'root_scratch'].every(id => r.checks.some(c => !c.ok && c.id === id)))) actions.push('spot-kit');
  // A spot host without a separate data volume satisfies data_disk via root_scratch (~/fleet-work on /);
  // if neither passed, spot-kit (catchupStep) creates ~/fleet-work so remeasurement can restore B-PREGATE/B-SHARD.
  const missingSpotScratch = r.checks.some(c => !c.ok && c.id === 'data_disk')
    && !r.checks.some(c => c.ok && c.id === 'root_scratch');
  if (usesRelay(h) && missingSpotScratch && !actions.includes('spot-kit')) actions.push('spot-kit');
  const restoreModules = !usesRelay(h) && r.passed?.includes('work_tree') && r.failed.includes('node_modules');
  if (restoreModules || r.checks.some(c => !c.ok && ['work_tree', 'repo', 'git_identity', 'gate_runtime'].includes(c.id))) actions.push('fixed-kit');
  if (pulled) return actions; // A lease-bound brain never receives a mirrored login.
  // The same role authorization as periodic mirror push, including newly enrolled workers.
  if (r.brainAuth === 'missing' && givenLogin(' health:ready|health:onboarding|health:degraded')) actions.push('brain-auth');
  return actions;
}

export function liveApply(policy: ReadinessPolicy, ssh: SshPort, toolsHome = homedir(), stateRoot?: string,
  pushMirror?: (host: string) => { rc: number }): Apply {
  return async (action, fact, missing) => {
    const host = fact.host;
    if (action === 'brain-copy-cleanup') {
      if (stateRoot) {
        const ledgerPath = secretLeaseStorePath(stateRoot);
        if (existsSync(ledgerPath)) {
          let rows;
          try { rows = readLeaseRecords(ledgerPath); } catch { return false; }
          const target = { kind: 'host' as const, host, remoteDir: CODEX_LEASE_REMOTE_DIR };
          const key = leaseTargetKey(target);
          if (rows.some(row => leaseTargetKey(row.target) === key)) {
            const active = findActiveLease(rows, target);
            if (!active || active.expiresAt <= Date.now()) return false;
          }
        }
      }
      const script = `set -e
M=$(node -e '
  const fs = require("node:fs"), path = require("node:path"), home = process.env.HOME;
  const dir = path.join(home, "${CODEX_LEASE_REMOTE_DIR}");
  const auth = path.join(dir, "auth.json");
  if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(auth).isFile()) process.exit(1);
  const s = JSON.parse(fs.readFileSync(auth, "utf8"));
  const p = Object.entries(s.providers || {}).find(([k, v]) => /^openai-codex(:|$)/.test(k) && v && v.source === "mirror" && !v.aliasOf)?.[1];
  if (!p || !p.tokens || p.tokens.refreshToken || p.tokens.refresh_token || typeof p.tokens.accessToken !== "string" || !p.tokens.accessToken || !(p.tokens.expiresAt > Date.now())) process.exit(1);
  if (p.lease && (p.lease.revokedAt !== undefined || !(p.lease.expiresAt > Date.now()))) process.exit(1);
  const codexHome = p.codexHome || path.join(dir, "codex-default");
  const cli = JSON.parse(fs.readFileSync(path.join(codexHome, "auth.json"), "utf8"));
  if (cli.auth_mode !== "chatgpt" || cli.OPENAI_API_KEY || cli.tokens?.refresh_token || cli.tokens?.refreshToken || cli.tokens?.access_token !== p.tokens.accessToken) process.exit(1);
  process.stdout.write(codexHome);
' 2>/dev/null)
[ -n "$M" ]
CODEX_HOME="$M" codex login status >/dev/null 2>&1
# The mirror answers, but a plain call reads its own home. Take the copy away only when no plain call or running process uses it,
# and put it back when a plain call no longer signs in.
node -e '
  const fs = require("node:fs"), host = process.env.HOME;
  ${nativeCopyUse}
  if (copyUse()) process.exit(1);
  const file = host + "/.codex/auth.json", aside = file + ".cleanup-" + process.pid;
  fs.renameSync(file, aside);
  if (plainShells.some(sh => run(sh, "codex login status").status !== 0)) {
    try { fs.linkSync(aside, file); } catch {} // a login made meanwhile wins
    fs.unlinkSync(aside);
    process.exit(1);
  }
  fs.unlinkSync(aside);
' 2>/dev/null`;
      return (await ssh(host, script, policy.sweep.probeTimeoutS * 1000)).status === 0;
    }
    if (action === 'main-copy') return refreshMainCopy(host, ssh, policy.sweep.probeTimeoutS * 1000);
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
      if (pushMirror) return pushMirror(host).rc === 0;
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
      const { fleetCheckoutScript, remoteHomePath, shellQuote } = await import('../fleet-conductor/index.js');
      const fleet = loadFleetConductorPolicy();
      // Install where the readiness probe actually looks. Leave existing trees untouched.
      const remoteRepo = '~/' + policy.repoPaths[0]!;
      const target = remoteHomePath(remoteRepo);
      script.push(checkoutScript(policy.repoPaths), `if [ -z "$R" ] && [ ! -e ${target} ]; then`, `mkdir -p "$(dirname ${target})"`,
        fleetCheckoutScript({ ...fleet, placement: { ...fleet.placement, remoteRepo } }),
        'bun install --frozen-lockfile', 'fi');
      if (missing.includes('work_tree')) {
        const originUrl = shellQuote(fleet.placement.repoUrl);
        script.push(checkoutScript(policy.repoPaths),
          `if [ -n "$R" ] && [ -z "$(git -C "$R" remote get-url origin 2>/dev/null | head -1)" ]; then`,
          `  git -C "$R" remote set-url origin ${originUrl} 2>/dev/null || git -C "$R" remote add origin ${originUrl}`,
          'fi');
      }
    } else if (!usesRelay(fact) && missing.includes('node_modules')) {
      // Repair the same existing checkout the probe selected. Spot catchup owns relay dependencies.
      script.push(checkoutScript(policy.repoPaths), '[ -n "$R" ]', 'cd "$R"', 'bun install --frozen-lockfile');
    }
    return (await ssh(host, script.join('\n'), policy.sweep.probeTimeoutS * 1000)).status === 0;
  };
}
