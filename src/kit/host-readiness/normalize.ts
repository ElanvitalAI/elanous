import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_LEASE_REMOTE_DIR, nativeCopyUse } from '../../secret/codex-cli-mirror.js';
import { findActiveLease, leaseTargetKey, readLeaseRecords, secretLeaseStorePath } from '../../secret/lease-store.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { effectiveTags, loadHostTagSchema, matchesSelector } from '../resource-facts/host-tags.js';
import { CODEX_ONLY_TAG } from '../resource-facts/codex-only-host.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import type { HostSweepResult, SshPort } from './live.js';
import { checkoutScript, type ReadinessPolicy } from './index.js';
import { refreshMainCopy } from './main-copy.js';
import { isWindowsHost } from './windows.js';
import { workMoveShell } from './work-move.js';
import { hostPath, hostPathShell } from '../../worker/host-layout.js';
import { serverBunPolicy, serverBunShell } from '../server-bun/index.js';

export type Repair = 'server-bun' | 'main-copy' | 'fixed-kit' | 'spot-kit' | 'brain-auth' | 'brain-copy-cleanup' | 'clean-codex-mirror' | 'data-disk';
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

export function isCodexMirrorTarget(h: HostFact, pulled = false): boolean {
  if (pulled || usesRelay(h)) return false;
  const schema = loadHostTagSchema(), selector = schema.topics['codex-mirror']?.select;
  if (!selector) return false;
  return matchesSelector({
    host: h.host, state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready', tags: effectiveTags(h.tags ?? [], h.roles, schema),
  }, selector + ' health:ready|health:onboarding|health:degraded', schema);
}

export function repairs(h: HostFact, r: HostSweepResult, pulled = false, gapChecks: readonly string[] = []): Repair[] {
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
  // A server that gets the Codex loan only (the standby HQ) keeps its own file too.
  if (givenLogin('') && !h.tags?.includes(CODEX_ONLY_TAG) && !usesRelay(h) && r.brainCopyWatch && !r.brainCopyUsed && !r.mirrorFailure && r.brainAuth === 'ok'
    && r.passed?.includes('codex_mirror') && r.passed?.includes('brain_login')) {
    actions.push('brain-copy-cleanup');
  }
  if (!h.paid || !h.paidApproved || !h.tags?.some(t => ['billing:fixed', 'billing:spot', 'billing:ondemand'].includes(t))) return actions;
  if (r.failed.includes('server_bun')) actions.push('server-bun');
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
  const mirrorTarget = isCodexMirrorTarget(h, pulled);
  if (r.mirrorFailure && !mirrorTarget) actions.push('clean-codex-mirror');
  if ((gapChecks.includes('data_disk') && r.checks.some(c => !c.ok && c.id === 'data_disk')) || (r.workLeft && !usesRelay(h))) actions.push('data-disk');
  if (pulled) return actions; // A lease-bound brain never receives a mirrored login.
  // The same role authorization as periodic mirror push, including newly enrolled workers.
  if (r.brainAuth === 'missing' && mirrorTarget) actions.push('brain-auth');
  return actions;
}

function dataDiskRepairScript(dataMount: string): string {
  if (!/^\/[A-Za-z0-9._@/-]*$/u.test(dataMount) || dataMount.split('/').includes('..')) throw new Error('Invalid data_mount');
  const mount = `'${dataMount.replaceAll("'", "'\\''")}'`;
  return [
    'set -e',
    workMoveShell(),
    `M=${mount}`,
    'ROOT_DEV=$(dev /)',
    'DATA_DEV=$(dev "$M")',
    '[ -n "$DATA_DEV" ] && [ "$DATA_DEV" != "$ROOT_DEV" ] && [ -d "$M" ] && [ -w "$M" ] || exit 1',
    'TARGET="$M/fleet-work"',
    'mkdir -p "$TARGET"',
    'one_at_a_time || exit 1',
    `FW=${hostPathShell(hostPath('work', { owner: 'fleet' }))}`,
    'if [ -L "$FW" ]; then',
    '  [ "$(dev "$FW")" = "$DATA_DEV" ] || exit 1',
    'elif [ -e "$FW" ]; then',
    '  [ -d "$FW" ] || exit 1',
    '  if [ "$(dev "$FW")" != "$DATA_DEV" ]; then',
    // A name that is in both folders is for a person: nothing is moved.
    '    RELS=$(cd "$FW" && find . -mindepth 1 | sed \'s|^\\./||\')',
    '    while IFS= read -r rel; do',
    '      [ -n "$rel" ] || continue',
    '      src="$FW/$rel"',
    '      dst="$TARGET/$rel"',
    '      if [ -d "$src" ] && [ ! -L "$src" ]; then',
    '        [ ! -e "$dst" ] && [ ! -L "$dst" ] || { [ -d "$dst" ] && [ ! -L "$dst" ]; } || exit 1',
    '      else',
    '        [ ! -e "$dst" ] && [ ! -L "$dst" ] || exit 1',
    '      fi',
    '    done <<EOF',
    '$RELS',
    'EOF',
    // Work that runs in it, or no room for it: it stays where it is and works on.
    '    if in_use "$(cd "$FW" && pwd -P)"; then keep "$FW" "a running program still uses it"; exit 1; fi',
    '    if ! fits "$FW"; then keep "$FW" "the data disk has no room for it"; exit 1; fi',
    '    OLD="$FW.moving-$(date +%s)"',
    '    [ ! -e "$OLD" ] && mv "$FW" "$OLD"',
    '    rm -f "$FW.why"',
    '    ln -s "$TARGET" "$FW"',
    // A program that made the folder anew between the two steps: the link then lies inside it. The next pass moves that one too.
    '    if [ ! -L "$FW" ]; then rm -f "$FW/fleet-work"; exit 1; fi',
    '  fi',
    'else',
    '  ln -s "$TARGET" "$FW"',
    'fi',
    'finish_all',
  ].join('\n');
}

export function liveApply(policy: ReadinessPolicy, ssh: SshPort, toolsHome = homedir(), stateRoot?: string,
  pushMirror?: (host: string) => { rc: number }): Apply {
  return async (action, fact, missing) => {
    const host = fact.host;
    if (action === 'data-disk') {
      return (await ssh(host, dataDiskRepairScript(policy.dataMount ?? '/data'), policy.sweep.probeTimeoutS * 1000)).status === 0;
    }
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
    if (action === 'server-bun') {
      // Only the official file with the sum HQ holds can take the place of the live one.
      return (await ssh(host, serverBunShell(serverBunPolicy()), policy.sweep.probeTimeoutS * 1000)).status === 0;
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
      return mirror.liveDeps().push(host, !!fact.tags?.includes(CODEX_ONLY_TAG)).rc === 0;
    }
    if (action === 'clean-codex-mirror') {
      const clean = `node -e '
        const fs=require("node:fs"),path=require("node:path"),dir=path.join(process.env.HOME||"","${CODEX_LEASE_REMOTE_DIR}");
        const file=path.join(dir,"auth.json");
        const removeUnusableStore=()=>{
          fs.rmSync(path.join(dir,"codex-default"),{recursive:true,force:true});
          fs.rmSync(path.join(dir,"codex-accounts"),{recursive:true,force:true});
          fs.rmSync(file,{force:true});
        };
        if(fs.existsSync(file)){
          let s;
          try{s=JSON.parse(fs.readFileSync(file,"utf8"));}catch{removeUnusableStore();process.exit(0);}
            if(s&&typeof s==="object"&&s.providers&&typeof s.providers==="object"){
              if(!Object.hasOwn(s.providers,"openai-codex")) fs.rmSync(path.join(dir,"codex-default"),{recursive:true,force:true});
              for(const [k,p] of Object.entries(s.providers)){
                if(k!=="openai-codex"&&!k.startsWith("openai-codex:"))continue;
                const account=k==="openai-codex"?"":k.slice("openai-codex:".length);
                if(account&&!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(account))continue;
                const home=account?path.join(dir,"codex-accounts",account):path.join(dir,"codex-default");
                let valid=false;
                try{
                  const t=p.tokens,lease=p.lease,cli=JSON.parse(fs.readFileSync(path.join(home,"auth.json"),"utf8"));
                  valid=!!t&&Number.isFinite(t.expiresAt)&&t.expiresAt>Date.now()&&!t.refreshToken&&!t.refresh_token
                    &&typeof t.accessToken==="string"&&!!t.accessToken&&(!p.codexHome||p.codexHome===home)
                    &&(!lease||(lease.kind==="oauth"&&lease.provider==="codex"&&typeof lease.leaseId==="string"&&!!lease.leaseId
                      &&typeof lease.owner==="string"&&Number.isFinite(lease.issuedAt)&&Number.isFinite(lease.expiresAt)&&lease.expiresAt>Date.now()&&lease.revokedAt===undefined))
                    &&cli.auth_mode==="chatgpt"&&!cli.OPENAI_API_KEY&&!cli.tokens?.refresh_token&&!cli.tokens?.refreshToken&&cli.tokens?.access_token===t.accessToken;
                }catch{}
                if(!valid){fs.rmSync(home,{recursive:true,force:true});delete s.providers[k];}
              }
              if(Object.keys(s.providers).length){const t=file+"."+process.pid+".tmp";fs.writeFileSync(t,JSON.stringify(s),{mode:0o600});fs.renameSync(t,file);}
              else fs.rmSync(file,{force:true});
            }else removeUnusableStore();
        }else removeUnusableStore();
      '`;
      return (await ssh(host, clean, policy.sweep.probeTimeoutS * 1000)).status === 0;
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
        'bun install --frozen-lockfile', 'did_install=1', 'fi');
      if (missing.includes('work_tree')) {
        const originUrl = shellQuote(fleet.placement.repoUrl);
        script.push(checkoutScript(policy.repoPaths),
          `if [ -n "$R" ] && [ -z "$(git -C "$R" remote get-url origin 2>/dev/null | head -1)" ]; then`,
          `  git -C "$R" remote set-url origin ${originUrl} 2>/dev/null || git -C "$R" remote add origin ${originUrl}`,
          'fi');
      }
    }
    if (!usesRelay(fact) && missing.includes('node_modules')) {
      // Repair the same existing checkout the probe selected. Spot catchup owns relay dependencies.
      script.push('if [ "${did_install:-}" != 1 ]; then', checkoutScript(policy.repoPaths), '[ -n "$R" ]', 'cd "$R"', 'bun install --frozen-lockfile', 'fi');
    }
    return (await ssh(host, script.join('\n'), policy.sweep.probeTimeoutS * 1000)).status === 0;
  };
}
