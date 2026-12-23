// kit/elan-organ/guardian-pod-pool-gate — GUARDIAN-POD-POOL-GATE-WIRE (0.4.18 P1 · OP 12-17 «래퍼 은퇴로 RED 멤버 자동 제외가 끊긴
// 건 내가 만든 공백이라 다음 판으로 미루지 않는다»).
// S: the launchd wrapper seat-state/RES-INFRA/pool-gate.py (every 5 min) probed each Pod pool member (ⓐ registry name ⓑ image tag
//    == pin ⓒ one real credential call) and rewrote harness.podPool from a literal member list — OP retired it 12-17 (it fought the
//    guardian's single write door). kit/res-ops/pool-gate.ts kept only the decision rules: nothing probed, nothing ran, nothing wrote.
// C: proposal memory survives failed writes. Only the shared config writer ledger proves a committed exclusion.
// A: snapshot ownership before probing and compare it again under the config lock. Restore only measured GREEN members.
// Observation: verdicts and applied records. Recovery: retry contention next tick, leave unowned zeros to the operator.
import { randomUUID } from 'node:crypto';
import { poolSnapshot, type GateCommit, type PoolSnapshot } from '../../user-config/pool-writer.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { actsPath } from './act-doors.js';
import { GUARDIAN_ORGAN, parsePoolParts, poolSpecOf, type GuardianLever, type PullCtx } from './guardian-levers.js';
import type { PoolGateMemberProbe, PoolGateMemberState } from '../res-ops/pool-gate.js';

export type MemberVerdict = 'green' | 'red' | 'unknown';
/** remembered live cap of a member taken to 0 (null = the spec had no `:N` — restore without one) */
export type CapMemory = Readonly<Record<string, number | null>>;
export const memberKey = (context: string, host: string | null): string => `${context}@${host ?? 'local'}`;
export const memberName = (host: string | null): string => host ?? 'local';

/** Historical memory is only a proposal hint. Owned caps come from the current write generation. */
export function gateSpecPlan(spec: string, verdicts: Readonly<Record<string, MemberVerdict>>, memory: CapMemory, owned: CapMemory = {}):
  { readonly ok: true; readonly next: string; readonly memory: CapMemory; readonly proposals: readonly string[]; readonly why: string }
  | { readonly ok: false; readonly proposals: readonly string[]; readonly why: string } {
  const parts = parsePoolParts(spec);
  if (!parts) return { ok: false, proposals: [], why: `harness.podPool «${spec}» unreadable — not rewritten` };
  const mem: Record<string, number | null> = { ...memory };
  const next = parts.map(p => ({ ...p }));
  const localCap = next.find(p => !p.host)?.cap;
  const restored: string[] = [];
  const out: string[] = []; const proposals: string[] = [];
  for (const p of next) {
    const key = memberKey(p.context, p.host);
    const v = verdicts[memberName(p.host)] ?? 'unknown';
    const live = p.cap === null || p.cap > 0;
    // #47623 r1e ②: only ever ADDED — an existing remembered cap is kept (never overwritten by a later, smaller live cap)
    if (v === 'red' && live) { if (!(key in mem)) mem[key] = p.cap; (p as { cap: number | null }).cap = 0; out.push(memberName(p.host)); }
    else if (v === 'green' && !live && Object.hasOwn(owned, key)) {
      p.cap = owned[key]!;
      restored.push(memberName(p.host));
    }
    else if (v === 'green' && !live && key in mem) proposals.push(`${memberName(p.host)} GREEN at :0 — restore to ${mem[key] === null ? 'the default cap' : `:${mem[key]}`} by hand (eln config set harness.podPool … --expect …) · no confirmed guardian write`);
  }
  if (!out.length && !restored.length) return { ok: false, proposals, why: 'no member to take out (RED live members only · unknown = untouched)' };
  if (!next.some(p => p.cap === null || p.cap > 0)) {
    // never every member at 0: the local member (no ssh host) stays live at the cap IT had — only when this plan took it out
    const local = next.find(p => !p.host);
    if (!local || !out.includes('local')) return { ok: false, proposals, why: `every member would be at 0 (${out.join(',')} RED) and no live local member to keep — not written (OP)` };
    (local as { cap: number | null }).cap = localCap ?? null;
    out.splice(out.indexOf('local'), 1);
    if (!out.length) return { ok: false, proposals, why: 'no change after keeping the local member live' };
  }
  return { ok: true, next: poolSpecOf(next), memory: mem, proposals, why: [out.length && `out ${out.join(',')}`, restored.length && `restored ${restored.join(',')}`].filter(Boolean).join(' · ') };
}

// ── probes (read-only) ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ProbeRun { (host: string | null, cmd: string, timeoutSec: number): { readonly rc: number | null; readonly out: string } }

/** Pure: the credential probe output → the engine's credCall word (the retired wrapper's rule, kept). */
export function credCallOf(out: string, rc: number | null): PoolGateMemberProbe['credCall'] {
  if (rc === null) return 'failed';
  if (out.includes('PROBE_BUSY')) return 'busy';
  if (out.includes('401') || /unauthorized/iu.test(out)) return 'unauthorized';
  return out.includes('tokens used') && !/error/iu.test(out.slice(0, 200)) ? 'ok' : 'failed';
}

/** The probe commands (the retired wrapper's ⓐⓑⓒ — read-only: no registry rename, no image copy). */
export const PROBE = {
  registry: 'docker inspect k3d-elanous-registry >/dev/null 2>&1',
  image: (pin: string): string => `curl -fsSI -m 6 -H 'Accept: application/vnd.docker.distribution.manifest.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.oci.image.index.v1+json' http://localhost:5050/v2/elanous-harness/manifests/${pin} | tr -d '\\r' | grep -i '^docker-content-digest'`,
  // CODEX-PROBE-LEAK (12-02): single-flight mkdir lock · timeout -k · reap only the app-server orphans THIS call made · the pinned binary first
  cred: (remote: boolean, timeoutS: number, staleMin: number): string => ['export PATH=/opt/homebrew/bin:$PATH; L=/tmp/pool-gate-codex-probe.lock; ',
    `if ! mkdir $L 2>/dev/null; then if [ -n "$(find $L -maxdepth 0 -mmin +${staleMin} 2>/dev/null)" ]; then rmdir $L 2>/dev/null; mkdir $L 2>/dev/null || { echo PROBE_BUSY; exit 0; }; else echo PROBE_BUSY; exit 0; fi; fi; `,
    'CX=codex; for x in $HOME/.local/share/codex-pin/*/bin/codex; do [ -x "$x" ] && CX=$x; done; ',
    `H=${remote ? '$HOME/.elanous/remote-parent-credentials/cli-mirror/codex-default' : '$HOME/.codex'}; [ -f $H/auth.json ] || H=$HOME/.codex; cd /tmp; `,
    'B=" $(pgrep -f "codex app-server" | tr "\\n" " ") "; ',
    `CODEX_HOME=$H timeout -k 5 ${timeoutS} $CX exec --skip-git-repo-check -s read-only "OK 한 단어" </dev/null 2>&1 | tail -4; `,
    'sleep 2; for p in $(pgrep -f "codex app-server"); do case "$B" in *" $p "*) ;; *) [ "$(ps -o ppid= -p $p | tr -d " ")" = 1 ] && kill $p 2>/dev/null;; esac; done; ',
    'rmdir $L 2>/dev/null'].join(''),
} as const;

/** ssh's own exit 255 (remote) · a timeout / spawn failure (no exit code) — the host was not reached. */
const unreachable = (host: string | null, rc: number | null): boolean => rc === null || (host !== null && rc === 255);

/** One member's probe (registry · image tag · credential — the credential only when the cache is cold, as the engine reads it) · null = unmeasured. */
export function probeMember(o: { readonly host: string | null; readonly spec: string; readonly pin: string | null; readonly run: ProbeRun;
  readonly credFresh: boolean; readonly timeoutS: number; readonly staleMin: number}): PoolGateMemberProbe | null {
  const name = memberName(o.host);
  const reg = o.run(o.host, PROBE.registry, 20);
  // an unreachable host (ssh's own 255 · a timeout / spawn failure) is UNMEASURED — never RED (12-18 01:4x: msb1 ssh timed out and the
  // probe read «registry absent»; a RED there would have emptied the pool) · null → the member stays untouched
  if (unreachable(o.host, reg.rc)) return null;
  const registryOk = reg.rc === 0;
  // #47623 r1 ①: EVERY call's transport failure is unmeasured (a link cut between the registry and the image / credential call
  // must not read as RED) — and no pin = the image cannot be judged = unmeasured
  if (!o.pin) return null;
  const img = o.run(o.host, PROBE.image(o.pin), 20);
  if (unreachable(o.host, img.rc)) return null;
  const imageTagPresent = /docker-content-digest/iu.test(img.out);
  let credCall: PoolGateMemberProbe['credCall'] = 'skipped';
  if (!o.credFresh) {
    // the account's own default model (no model named here — the probe asks «does this credential answer», not «which model»)
    const r = o.run(o.host, PROBE.cred(!!o.host, o.timeoutS, o.staleMin), o.timeoutS + 20);
    if (unreachable(o.host, r.rc)) return null;
    credCall = credCallOf(r.out, r.rc);
  }
  return { name, spec: o.spec, registryOk, imageTagPresent, credCall };
}

// ── the lever ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GateState {
  /** remembered caps of the members the gate took to 0 — historical proposal hints only */
  readonly memory: CapMemory; readonly cred: Readonly<Record<string, PoolGateMemberState>>; readonly verdicts?: Readonly<Record<string, MemberVerdict>>; readonly at?: string;
  /** the write record: every spec the gate wrote (wrote ⊕ read-back recorded apart) — observation, never a restore key */
  readonly writes?: readonly { readonly at: string; readonly before: string; readonly wrote: string; readonly readbackMatch: boolean }[];
  /** members already carded for a restore proposal (one card per member until it is live again) */
  readonly proposed?: readonly string[];
}

export interface PoolGatePorts {
  readSpec(): string | null;
  probe(host: string | null, spec: string, credFresh: boolean): PoolGateMemberProbe | null;
  /** the engine (kit/res-ops evaluatePoolGate) — probes ⊕ cred state → green per member · null = unmeasured */
  evaluate(probes: readonly PoolGateMemberProbe[], cred: GateState['cred']): { readonly green: Readonly<Record<string, boolean>>; readonly cred: GateState['cred'] } | null;
  readState(): GateState;
  writeState(s: GateState): boolean;
  /** one guardian first-class card (the restore proposal) · true = posted */
  card(body: string): boolean;
  ownership?(spec: string): PoolSnapshot;
  /** CAS under the shared config lock (user-config/cas) */
  /** wrote = the CAS changed the file · readbackMatch = the spec read back right after equals `next` (both recorded apart) */
  casSpec(expected: string, next: string, gate?: GateCommit, undoGateId?: string): { readonly wrote: boolean; readonly readbackMatch: boolean; readonly line: string };
  credCacheMin: number;
}

export function podPoolGateLever(ports: PoolGatePorts, now: Date): GuardianLever {
  let snapshot: PoolSnapshot | undefined;
  let before: string | null = null;
  let plan: { next: string; memory: CapMemory; why: string } | null = null;
  return {
    target: 'harness.podPool',
    snapshot: () => { before = ports.readSpec(); snapshot = before ? ports.ownership?.(before) : undefined; return { 'harness.podPool': before }; },
    pull: (ctx?: PullCtx) => {
      if (!before) return { ok: false, why: 'harness.podPool unset — nothing to gate' };
      const parts = parsePoolParts(before);
      if (!parts) return { ok: false, why: `harness.podPool «${before}» unreadable — act 0` };
      if (new Set(parts.map(p => memberName(p.host))).size !== parts.length)
        return { ok: false, why: 'ambiguous pool probe identity — act 0' };
      const st = ports.readState();
      const probes: PoolGateMemberProbe[] = [];
      for (const p of parts) {
        const name = memberName(p.host); const c = st.cred[name];
        const fresh = c?.credOk === true && typeof c.credAtMs === 'number' && now.getTime() - c.credAtMs < ports.credCacheMin * 60_000;
        const pr = ports.probe(p.host, poolSpecOf([p]), fresh);
        if (pr) probes.push(pr);
      }
      const ev = ports.evaluate(probes, st.cred);
      if (!ev) return { ok: false, why: 'pool gate unmeasured (engine) — act 0' };
      const verdicts: Record<string, MemberVerdict> = {};
      for (const p of parts) { const n = memberName(p.host); verdicts[n] = Object.hasOwn(ev.green, n) ? (ev.green[n] ? 'green' : 'red') : 'unknown'; }
      const base = { cred: ev.cred, verdicts, at: now.toISOString(), writes: st.writes ?? [] };
      const owned = snapshot?.row?.writer === 'guardian' ? snapshot.row.caps : {};
      const g = gateSpecPlan(before, verdicts, st.memory, owned);
      // restore proposals: one card per member at 0 (until it is live again) without writer evidence
      const live = new Set(parts.filter(p => p.cap === null || p.cap > 0).map(p => memberName(p.host)));
      const proposed = new Set((st.proposed ?? []).filter(m => !live.has(m)));
      for (const line of g.proposals) { const m = line.split(' ')[0]!; if (!proposed.has(m) && ports.card(`[GUARDIAN · Pod pool recovery proposal] ${line}`)) proposed.add(m); }
      if (!g.ok) {
        ports.writeState({ ...base, memory: st.memory, proposed: [...proposed] });
        return { ok: false, why: `${Object.entries(verdicts).map(([k, v]) => `${k}=${v}`).join(' ')} · ${g.why}${g.proposals.length ? ` · proposals ${g.proposals.length}` : ''}` };
      }
      plan = g;
      // Carry only surviving exclusions. A new RED uses its actual pre-write
      // cap, even when an earlier cycle remembered a different value.
      const caps: Record<string, number | null> = {};
      parsePoolParts(g.next)!.forEach((p, i) => {
        if (p.cap !== 0) return;
        const key = memberKey(p.context, p.host);
        const cap = parts[i]!.cap;
        if (cap !== 0) caps[key] = cap;
        else if (Object.hasOwn(owned, key)) caps[key] = owned[key]!;
      });
      const gate = snapshot && { expected: snapshot, id: randomUUID(), caps };
      if (!ctx || !ctx.record({ before, wrote: g.next, ...(gate && { gateId: gate.id }) })) return { ok: false, why: `${g.why} · undo record (applied) could not be written — act 0 (nothing changed)` };
      // the remembered caps are durable BEFORE the spec write and only ever grow — a crash anywhere keeps the cap of a member at 0
      const mem: Record<string, number | null> = { ...st.memory, ...g.memory };
      if (!ports.writeState({ ...base, memory: mem, proposed: [...proposed] })) return { ok: false, why: `${g.why} · remembered caps could not be saved — act 0 (nothing changed)` };
      const w = ports.casSpec(before, g.next, gate);
      if (!w.wrote) return { ok: false, why: `${g.why} · not written: ${w.line}` };
      // #47623 r1e ③: the write record's save is checked — a missing record is named on the result (the spec write itself happened)
      const recorded = ports.writeState({ ...base, memory: mem, proposed: [...proposed], writes: [...(st.writes ?? []), { at: now.toISOString(), before, wrote: g.next, readbackMatch: w.readbackMatch }].slice(-50) });
      return { ok: true, why: `${Object.entries(verdicts).map(([k, v]) => `${k}=${v}`).join(' ')} · ${g.why} · harness.podPool ${before} → ${g.next}${w.readbackMatch ? '' : ` · read back differs (${w.line}) — another writer after ours`}${recorded ? '' : ' · ⚠ 기록 누락: the write record could not be saved (the spec WAS written · the applied record holds before/wrote)'}` };
    },
    verify: () => { const now2 = ports.readSpec(); return { ok: !!plan && now2 === plan.next, why: `harness.podPool now ${now2 ?? '?'}` }; },
  };
}

/** The undo of a gate pull: CAS back to `before` only while the spec is still `wrote` (and the remembered caps back). */
/** The undo of a gate pull: CAS back to `before` only while the spec is still `wrote` · the remembered caps are NEVER touched (they only
 *  grow — an undo that overwrote them could lose the cap of a member a later write took to 0 again). */
export function undoPoolGate(ports: Pick<PoolGatePorts, 'casSpec'>, a: { before?: unknown; wrote?: unknown; gateId?: unknown }): { readonly ok: boolean; readonly why: string } {
  if (typeof a.before !== 'string' || typeof a.wrote !== 'string') return { ok: false, why: 'applied record has no before/wrote spec — not restored (OP)' };
  const w = ports.casSpec(a.wrote, a.before, undefined, typeof a.gateId === 'string' ? a.gateId : '');
  if (!w.wrote) return { ok: false, why: `not restored: ${w.line}` };
  return { ok: true, why: `harness.podPool ${a.wrote} → ${a.before}${w.readbackMatch ? '' : ` · read back differs (${w.line})`}` };
}

// ── live ports ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const gateStatePath = (stateRoot: string): string => join(dirname(actsPath(stateRoot, GUARDIAN_ORGAN)), 'pod-pool-gate-state.json');

export function livePoolGatePorts(stateRoot: string, configPath: string): PoolGatePorts {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const rs = require('../res-ops/registry.js') as typeof import('../res-ops/registry.js');
  const pg = require('../res-ops/pool-gate.js') as typeof import('../res-ops/pool-gate.js');
  const pol = rs.loadResOpsScriptMap().policies.poolGate;
  const readCfg = (): Record<string, unknown> | null => { try { return JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>; } catch { return null; } };
  const run: ProbeRun = (host, cmd, t) => {
    if (host !== null && !/^[A-Za-z0-9._-]+$/u.test(host)) return { rc: null, out: 'bad host' };
    const r = host === null ? spawnSync('bash', ['-c', cmd], { encoding: 'utf8', timeout: t * 1000 })
      : spawnSync('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', host, cmd], { encoding: 'utf8', timeout: t * 1000 });
    return { rc: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const sp = gateStatePath(stateRoot);
  return {
    credCacheMin: pol.credCacheMin,
    readSpec: () => { const h = readCfg()?.harness as { podPool?: unknown } | undefined; return typeof h?.podPool === 'string' && h.podPool ? h.podPool : null; },
    card: (body) => {
      // the one door for a child elanous (spawnElanousSync · universe stamp) — never a bare `eln` spawn
      const { spawnElanousSync } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
      const r = spawnElanousSync(['msg', 'post', '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'request', '--intent', 'decision', '--body', body.slice(0, 900)], { encoding: 'utf8', timeout: 30_000 });
      return r.status === 0;
    },
    probe: (host, spec, credFresh) => {
      const h = readCfg()?.harness as { imageCommit?: unknown } | undefined;
      const pin = typeof h?.imageCommit === 'string' && /^[0-9a-f]{12,40}$/u.test(h.imageCommit) ? h.imageCommit.slice(0, 12) : null;
      return probeMember({ host, spec, pin, run, credFresh, timeoutS: pol.probeTimeoutS, staleMin: pol.probeLockStaleMin });
    },
    evaluate: (probes, cred) => {
      try {
        const d = pg.evaluatePoolGate({ stateRoot, actor: 'GUARDIAN', nowMs: Date.now(), drillWindow: false, currentPodPool: [], probes, state: cred, policy: pol });
        return { green: Object.fromEntries(d.verdicts.map(v => [v.name, v.green])), cred: d.nextState };
      } catch { return null; }
    },
    readState: () => { try { return existsSync(sp) ? JSON.parse(readFileSync(sp, 'utf8')) as GateState : { memory: {}, cred: {} }; } catch { return { memory: {}, cred: {} }; } },
    writeState: (s) => {
      const { renameSync, mkdirSync } = require('node:fs') as typeof import('node:fs');
      // durable: tmp ⊕ fsync → rename → directory fsync (the remembered caps must survive a crash after the spec write)
      try {
        const { openSync, writeSync, fsyncSync, closeSync } = require('node:fs') as typeof import('node:fs');
        mkdirSync(dirname(sp), { recursive: true });
        const tmp = `${sp}.${process.pid}.tmp`;
        const fd = openSync(tmp, 'w'); try { writeSync(fd, JSON.stringify(s)); fsyncSync(fd); } finally { closeSync(fd); }
        renameSync(tmp, sp);
        const dfd = openSync(dirname(sp), 'r'); try { fsyncSync(dfd); } finally { closeSync(dfd); }
        return true;
      } catch { return false; }
    },
    ownership: spec => poolSnapshot(configPath, spec),
    casSpec: (expected, next, gate, undoGateId) => {
      const { casUserConfigPath } = require('../../user-config/cas.js') as typeof import('../../user-config/cas.js');
      const r = casUserConfigPath({ path: configPath, key: 'harness.podPool', expected, next, gate, undoGateId });
      if (!r.wrote) return { wrote: false, readbackMatch: false, line: r.line };
      const after = (readCfg()?.harness as { podPool?: unknown } | undefined)?.podPool;
      return after === next ? { wrote: true, readbackMatch: true, line: r.line } : { wrote: true, readbackMatch: false, line: `read back ${String(after)} after writing ${next}` };
    },
  };
}
