// HEAL: observe RED → bounded private browser login → independent GREEN → capability tag.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import raw from '../../../graphs/policies/auth-device.yaml';
import { deviceAttemptCap, devicePolicy, deviceTimeout } from '../../auth/device.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { writeFileAtomic0600 } from '../../nexus/config/secrets/vault/meta.js';
import { openMsgStore } from '../../msg/msg-store.js';
import type { HostFact } from '../resource-facts/types.js';
import { liveReadinessGate, type ReadinessPolicy } from './index.js';
import type { HostSweepResult } from './live.js';
import { usesRelay } from './normalize.js';

const policy = (raw as unknown as { readiness: { owner: string; pending_expiry_ms: number; checks: Record<string, string> } }).readiness;
export const authChecks = policy.checks;
export type AuthDoor = (provider: string, host: string) => Promise<Record<string, unknown>>;
export const liveAuthDoor: AuthDoor = async (provider, host) =>
  (await import('../../tool-runtime/desktop-browser-runtimes.js')).callDesktopBrowser('desktop_browser_device_auth', { provider, host });

export function wantedAuth(h: HostFact, p: ReadinessPolicy): string[] {
  if (usesRelay(h) || h.state !== 'active' || h.source !== 'ledger') return [];
  const roles = [...h.roles, ...(h.tags ?? []).filter(t => t.startsWith('role:')).map(t => t.slice(5))];
  const lanes = liveReadinessGate().contract?.lanes;
  const required = roles.flatMap(role => [...p.roleChecks?.[role] ?? [], ...lanes?.get(role) ?? []]);
  return Object.entries(authChecks).filter(([id, provider]) => required.includes(id)
    || h.tags?.some(t => t.startsWith(`body:${provider}=`))).map(([id]) => id);
}

// Only status bits cross SSH. Provider commands/patterns come from the device-auth policy.
export function authProbeScript(h: HostFact, p: ReadinessPolicy): string {
  const q = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  return wantedAuth(h, p).filter(id => id.includes(':')).flatMap(id => {
    const r = devicePolicy.providers[authChecks[id]!]!;
    if (!r.status) return [`echo '${id}=missing'`];
    const status = `(unset ${r.unset.join(' ')}; ${r.status.map(q).join(' ')} 2>&1) | grep -iE ${q(r.signed_in)} >/dev/null`;
    return [`if bash -o pipefail -c ${q(status)}; then echo '${id}=ok'; else echo '${id}=missing'; fi`];
  }).join('\n');
}

// A login runs at most two device timeouts (approve, then status), so a shorter expiry could start a second one beside it.
export const pendingExpiry = () => Math.max(2 * deviceTimeout(), Number.isFinite(policy.pending_expiry_ms) ? policy.pending_expiry_ms : 0);
const RESULTS = ['signed-in', 'handoff', 'refused', 'daily-cap', 'busy', 'unsupported', 'failed'];
// The bridge answered these before it sent anything, so no login began.
const NOT_SENT = ['desktop-ambiguous', 'desktop-instance-not-found'];

/** `pending` = a login whose end nobody has seen. Only its own reply, a passing check or its expiry ends it. */
interface State { day: string; attempts: number; episode?: number; pending?: { id: string; at: string } | boolean; blocked?: string; card?: boolean }
/** Root and door are explicit so the real sweep can be simulated without production state or credentials. */
export async function restoreAuth(root: string, h: HostFact, p: ReadinessPolicy, initial: HostSweepResult,
  probe: () => Promise<HostSweepResult>, now: () => Date, door: AuthDoor): Promise<HostSweepResult> {
  if (initial.outcome === 'unreachable') return initial;
  let result = initial;
  const actions = [...initial.actions ?? []];
  for (const id of wantedAuth(h, p)) {
    const provider = authChecks[id]!;
    // Remote Codex credentials belong to the owner: device login would create a refresh-capable hand copy.
    // Keep the measured failure visible; the mirror/lease repair path owns recovery.
    if (provider === 'codex' && !h.hq && !devicePolicy.local_hosts.includes(h.host)) {
      if (!result.passed?.includes(id)) actions.push(`${id}:mirror-required`);
      continue;
    }
    const dir = join(root, 'host-readiness', 'auth');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = createHash('sha256').update(JSON.stringify([h.host, provider])).digest('hex');
    const file = join(dir, key + '.json');
    const lock = await acquireLockAsync(file + '.lock', { breakDeadHolder: true });
    try {
      const day = now().toISOString().slice(0, 10);
      let state: State = { day, attempts: 0 };
      try {
        const row = JSON.parse(readFileSync(file, 'utf8'));
        if (!row || typeof row.day !== 'string' || !Number.isSafeInteger(row.attempts) || row.attempts < 0) throw Error('Invalid state');
        state = row;
      }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') state.blocked = 'recovery-state'; }
      const save = () => writeFileAtomic0600(file, dir, JSON.stringify(state) + '\n');
      if (state.day !== day) state = { ...state, day, attempts: 0 };
      if (result.passed?.includes(id)) { if (state.blocked || state.card) state.episode = (state.episode ?? 0) + 1; delete state.blocked; delete state.pending; delete state.card; save(); continue; }
      // A lost reply is «unknown», not «ended»: the login may still be active, also after this process restarted.
      if (state.pending) {
        if (typeof state.pending !== 'object') { state.pending = { id: 'unnumbered', at: now().toISOString() }; save(); }
        const age = now().getTime() - Date.parse(state.pending.at);
        if (age < pendingExpiry()) { actions.push(`${id}:relogin:pending`); continue; }
        delete state.pending;
        if (state.blocked === 'interrupted-login') delete state.blocked;
        save();
      }
      let step = state.blocked, late = false;
      while (!step && state.attempts < deviceAttemptCap()) {
        const attempt = { id: randomUUID(), at: now().toISOString() };
        state.attempts++; state.pending = attempt; save();
        let receipt: Record<string, unknown>;
        try { receipt = await door(provider, h.host); } catch { receipt = {}; }
        // Another process may have expired this attempt and started its own. This reply must not end that one.
        let owner: unknown;
        try { owner = JSON.parse(readFileSync(file, 'utf8')).pending?.id; } catch { /* unreadable = not ours */ }
        if (owner !== attempt.id) { actions.push(`${id}:relogin:late-reply-ignored`); late = true; break; }
        if (receipt.result !== 'deferred' && !RESULTS.includes(String(receipt.result)) && !NOT_SENT.includes(String(receipt.code))) {
          actions.push(`${id}:relogin:reply-lost`);
          const next = await probe().catch(() => null);
          if (next && next.outcome !== 'unreachable') result = next;
          if (next && next.outcome !== 'unreachable' && next.passed?.includes(id)) { delete state.pending; actions.push(`${id}:restored`); save(); }
          break;
        }
        delete state.pending;
        if (receipt.result === 'deferred') { state.attempts--; save(); break; }
        // Never retain bridge errors, URLs, cards or page facts. Only these fixed outcomes are public.
        const outcome = RESULTS.includes(String(receipt.result)) ? String(receipt.result) : 'failed';
        actions.push(`${id}:relogin:${outcome}`);
        if (outcome === 'handoff') step = 'browser-approval (passkey, 2FA or captcha)';
        else if (outcome !== 'signed-in' && outcome !== 'failed') step = outcome;
        else {
          const next = await probe().catch(() => null);
          if (next && next.outcome !== 'unreachable') result = next;
          if (next && next.outcome !== 'unreachable' && next.passed?.includes(id)) {
            actions.push(`${id}:restored`); delete state.blocked; delete state.card; save(); break;
          }
          if (state.attempts >= deviceAttemptCap()) step = outcome === 'signed-in' ? 're-probe' : 'device-code';
        }
        save();
      }
      if (!late && !state.pending && !result.passed?.includes(id) && (step || state.attempts >= deviceAttemptCap())) {
        state.blocked = step ?? 'daily-cap'; save();
        if (!state.card) {
          mkdirSync(join(root, 'msg'), { recursive: true });
          const store = openMsgStore(join(root, 'msg', 'messages.db'));
          try { store.appendWithProvenance({ from: 'HEAL', to: policy.owner, kind: 'incident',
            body: `Sign-in recovery for ${provider} on ${h.host} stopped at ${state.blocked}. Open the Elanous browser to complete sign-in, then re-run host readiness. Never paste credentials or codes into chat.` }, `auth-restore:${key}:${day}:${state.episode ?? 0}`); }
          finally { store.close(); }
          state.card = true; save();
        }
        actions.push(`${id}:handoff:${state.blocked}`);
      }
    } finally { lock.release(); }
  }
  return { ...result, actions };
}
