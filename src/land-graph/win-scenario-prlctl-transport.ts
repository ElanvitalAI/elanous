// 관측 = prlctl 상태 줄 · 게스트 결과 파일(UTF-8, base64 로 회수) · 되돌림 기록.
// 판단 근거 = 명시 대상(--prl-host · --prl-vm · --prl-snapshot) 또는 원장의 «VM 을 품은 호스트» 행(태그 prl-vm · prl-snapshot ·
//   WIN-TEST-HOST-PARALLELS-REGISTER) — VM 자체는 세계 원장 행이 아니다 · 기준 스냅샷은 이름으로 찾고 없으면 만들지 않는다.
// 수복과 인계 = 성공·실패 무관 스냅샷 되돌림 → suspended 확인 · 못 하면 restore.ok=false 로 OP 에게 정직하게.
// PRL-TRANSPORT-DEPLOY-RETRY (P0 · 감독14 실측 12-18): resume 직후 `prlctl exec` 가 간헐적으로 «PrlJob_GetResult: Invalid argument» —
//   파일은 전용 공유 폴더로 넘겨 exec 수를 줄이고(파일당 복사 1회), 멱등 호출만 그 오류에 한해 지수 대기 재시도 · 나머지는 fail-closed.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { DeploySettings, ScenarioTransport } from './win-scenario-runner.js';

export type PrlTarget = { host: string; vm: string; snapshot: string };
/** One prlctl call. `host` 'local' runs prlctl here, otherwise over ssh BatchMode. */
export type PrlRun = (args: string[], timeoutMs: number) => { status: number | null; stdout: string; stderr?: string; timedOut?: boolean };

const NAME = /^[\w{}][\w .{}-]{0,79}$/; // no leading '-': never read as a prlctl option
const HOST = /^(local|[a-zA-Z0-9][\w.-]{0,62})$/;
export function prlTarget(o: { prlHost?: string; prlVm?: string; prlSnapshot?: string }): PrlTarget {
  if (!o.prlHost || !HOST.test(o.prlHost) || !o.prlVm || !NAME.test(o.prlVm) || !o.prlSnapshot || !NAME.test(o.prlSnapshot))
    throw Error('--prl-host / --prl-vm / --prl-snapshot');
  return { host: o.prlHost, vm: o.prlVm, snapshot: o.prlSnapshot };
}

const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
/** Base64 frames come back on stdout: both branches need the same large buffer (default 1 MiB → ENOBUFS). */
export const PRL_MAX_BUFFER = 64 << 20;
export function prlRun(host: string, spawn: typeof spawnSync = spawnSync): PrlRun {
  return (args, timeoutMs) => {
    const r = host === 'local'
      ? spawn('prlctl', args, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: PRL_MAX_BUFFER })
      : spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, ['prlctl', ...args].map(sh).join(' ')],
        { timeout: timeoutMs, encoding: 'utf8', maxBuffer: PRL_MAX_BUFFER });
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ENOENT' : String(r.stderr ?? ''), ...(timedOut ? { timedOut } : {}) };
  };
}

/** The observed transient invalid-argument answer may be printed as either SDK operation name; only these two forms are retried. */
export const PRL_TRANSIENT = /PrlJob_Get(?:Result|RetCode):\s*Invalid argument/i;
const GUEST_STARTING = /Unable to open new session/i;
export type ExecRetry = { tries: number; baseMs: number; maxMs: number };
export const NO_RETRY: ExecRetry = { tries: 1, baseMs: 0, maxMs: 0 };
const sleepSync = (ms: number) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
/** Run an IDEMPOTENT prlctl call; on the transient answer only, wait baseMs·2^n (capped) and run it again, up to `tries` calls. */
export function retryTransient(call: () => ReturnType<PrlRun>, r: ExecRetry = NO_RETRY, sleep = sleepSync) {
  for (let i = 1; ; i++) {
    const out = call();
    const transient = out.status !== null && out.status !== 0 && !out.timedOut && PRL_TRANSIENT.test((out.stderr ?? '') + '\n' + out.stdout);
    if (!transient || i >= r.tries) return transient ? { ...out, transientExhausted: true } : out;
    sleep(Math.min(r.maxMs, r.baseMs * 2 ** (i - 1)));
  }
}

/** The carrier's dedicated shared folder (policy host_share ↔ guest_share · never the home share): one private sub-folder per run.
 *  Bytes go in on the carrier side (ssh `cat >` · local write), the guest copies them out with one exec per file. */
export type CarrierShare = { guestDir: string; put(name: string, bytes: Buffer): void; putFile?(name: string, file: string): void; cleanup(): void };
export function carrierShare(host: string, o: { hostShare: string; guestShare: string; home?: string }, spawn: typeof spawnSync = spawnSync,
  id = randomUUID()): CarrierShare {
  if (!HOST.test(host) || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(o.hostShare) || o.hostShare.split('/').some(x => x === '..' || x === '.') ||
      !/^\\\\[\w.-]+(?:\\[\w.-]+)+$/.test(o.guestShare)) throw Error('carrier share');
  const rel = o.hostShare + '/' + id;
  const local = host === 'local' ? join(o.home ?? homedir(), rel) : null;
  const ssh = (cmd: string, input?: Buffer) => spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, cmd],
    { timeout: 120_000, encoding: 'utf8', ...(input ? { input } : {}) });
  return {
    guestDir: o.guestShare + '\\' + id,
    put(name, bytes) {
      if (!/^[\w.-]+$/.test(name)) throw Error('guest name');
      // ps1-encoding: not-ps1 preserve supplied carrier-share bytes without changing guest artifacts
      if (local) { mkdirSync(local, { recursive: true, mode: 0o700 }); writeFileSync(join(local, name), bytes, { mode: 0o644 }); return; }
      const r = ssh(`mkdir -p -- ${sh(rel)} && cat > ${sh(rel + '/' + name)}`, bytes);
      if (r.error || r.status !== 0) throw Error('share put');
    },
    putFile(name, file) {
      if (!/^[\w.-]+$/.test(name)) throw Error('guest name');
      if (local) { mkdirSync(local, { recursive: true, mode: 0o700 }); copyFileSync(file, join(local, name)); return; }
      if (ssh(`mkdir -p -- ${sh(rel)}`).status !== 0) throw Error('share directory');
      const r = spawn('scp', ['-o', 'BatchMode=yes', resolve(file), host + ':' + rel + '/' + name], { timeout: 120_000, encoding: 'utf8' });
      if (r.error || r.status !== 0) throw Error('share file');
    },
    cleanup() { if (local) rmSync(local, { recursive: true, force: true }); else ssh(`rm -rf -- ${sh(rel)}`); },
  };
}

/** Guest-side helper bound to one VM and one private temp folder. Every value crosses as ASCII
 *  (base64): prlctl breaks long or quoted arguments and the console answers in the guest code page. */
export function guest(run: PrlRun, vm: string, timeoutMs: number, id = randomUUID(),
  opts: { retry?: ExecRetry; share?: CarrierShare; settle?: number; sleep?: (ms: number) => void } = {}) {
  const dir = `(Join-Path $env:TEMP 'eln-prl-${id}')`;
  const raw = (body: string, ms = timeoutMs) =>
    run(['exec', vm, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', body], ms);
  /** Idempotent bodies only (mkdir · write a numbered part · combine · copy · read): retried on the transient answer. */
  const ps = (body: string, ms = timeoutMs) => retryTransient(() => raw(body, ms), opts.retry, opts.sleep);
  const must = (r: ReturnType<PrlRun> & { transientExhausted?: boolean }, what: string) => {
    if (r.timedOut) throw Object.assign(Error(what + ' timeout'), { code: 'ETIMEDOUT' });
    if (r.status !== 0) throw Error(r.transientExhausted ? what + ' (prlctl transient, retries exhausted)' : what);
    return r;
  };
  return {
    id, dir,
    /** Right after resume the guest tools answer late (and flap): poll a no-op until it answers `settle` times in a row. */
    async ready(maxMs = 90_000, gapMs = 2_000) {
      const end = Date.now() + maxMs;
      const remaining = () => {
        const ms = end - Date.now();
        if (ms <= 0) throw Object.assign(Error('guest not ready'), { code: 'ETIMEDOUT' });
        return ms;
      };
      let ok = 0;
      while (ok < (opts.settle ?? 1)) {
        const probe = () => {
          const answer = raw('exit 0', Math.min(30_000, remaining()));
          // Tools may start after the VM reaches running. Poll this readiness-only error.
          if (answer.status !== 0 && GUEST_STARTING.test((answer.stderr ?? '') + answer.stdout)) {
            ok = 0; return { ...answer, starting: true };
          }
          if (answer.status !== 0) ok = 0;
          return answer;
        };
        if (opts.retry) {
          const answer = retryTransient(probe, opts.retry, ms => (opts.sleep ?? sleepSync)(Math.min(ms, remaining())));
          if ('starting' in answer) {
            await new Promise(r => setTimeout(r, Math.min(gapMs, remaining()))); continue;
          }
          must(answer, 'guest readiness');
        } else {
          // Legacy callers without a retry policy poll while guest tools have no answer.
          const answer = probe();
          if (answer.timedOut || answer.status === null) must(answer, 'guest readiness');
          if (answer.status !== 0) {
            const output = `${answer.stderr ?? ''}\n${answer.stdout}`;
            if (!PRL_TRANSIENT.test(output) && !GUEST_STARTING.test(output))
              must(answer, 'guest readiness');
            await new Promise(r => setTimeout(r, Math.min(gapMs, remaining())));
            continue;
          }
        }
        remaining();
        ok++;
      }
    },
    mkdir() { must(ps(`New-Item -ItemType Directory -Force -Path ${dir} | Out-Null`), 'guest mkdir'); },
    /** Read-only: does any of these guest paths exist? (the carrier's home share must not be exposed) */
    visible(paths: readonly string[]) {
      if (!paths.every(x => /^\\\\[\w.-]+(?:\\[\w.-]+)+$/.test(x))) throw Error('guest path');
      const r = must(ps(`$ErrorActionPreference = 'Stop'; if (${paths.map(x => `(Test-Path -LiteralPath '${x}')`).join(' -or ')}) { 'yes' } else { 'no' }`), 'guest check');
      const answer = r.stdout.trim();
      if (answer !== 'yes' && answer !== 'no') throw Error('guest check: unexpected response');
      return answer === 'yes';
    },
    /** With a carrier share: one host-side write ⊕ one guest copy. Without: numbered base64 parts (each write idempotent, so a
     *  transient retry never doubles a chunk) combined once after a part-count check. */
    put(name: string, bytes: Buffer, chunk = 1000) {
      if (!/^[\w.-]+$/.test(name)) throw Error('guest name');
      if (!Number.isSafeInteger(chunk) || chunk <= 0) throw Error('guest chunk size');
      if (opts.share) {
        opts.share.put(name, bytes);
        must(ps(`Copy-Item -Force -LiteralPath '${opts.share.guestDir}\\${name}' -Destination (Join-Path ${dir} '${name}')`), 'guest put');
        return;
      }
      const b64 = bytes.toString('base64');
      if (!b64) {
        must(ps(`$ErrorActionPreference = 'Stop'; [IO.File]::WriteAllBytes((Join-Path ${dir} '${name}'), [byte[]]@())`), 'guest put');
        return;
      }
      let n = 0;
      for (let i = 0; i < b64.length || i === 0; i += chunk, n++)
        must(ps(`Set-Content -NoNewline -Encoding ascii -LiteralPath (Join-Path ${dir} '${name}.b64.${n}') -Value '${b64.slice(i, i + chunk)}'`), 'guest put');
      must(ps(`$ErrorActionPreference = 'Stop'; $p = 0..${n - 1} | % { Get-Content -Raw -LiteralPath (Join-Path ${dir} ('${name}.b64.' + $_)) }; ` +
        `[IO.File]::WriteAllBytes((Join-Path ${dir} '${name}'), [Convert]::FromBase64String(($p -join '').Trim()))`), 'guest put');
    },
    /** Large bundles cross as files, never as child stdin buffers. */
    putFile(name: string, file: string) {
      if (!/^[\w.-]+$/.test(name) || !opts.share?.putFile) throw Error('file share unavailable');
      opts.share.putFile(name, file);
      must(ps(`Copy-Item -Force -LiteralPath '${opts.share.guestDir}\\${name}' -Destination (Join-Path ${dir} '${name}')`), 'guest put');
    },
    get(name: string): Buffer {
      if (!/^[\w.-]+$/.test(name)) throw Error('guest name');
      const r = must(ps(`[Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path ${dir} '${name}')))`), 'guest get');
      const encoded = r.stdout.trim();
      // Buffer's base64 decoder silently accepts broken input; never turn an
      // unreadable guest response into apparently successful file bytes.
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw Error('guest get: invalid base64');
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) throw Error('guest get: invalid base64');
      return bytes;
    },
    /** Run a pushed .ps1 as the logged-in user. Output goes to files, never to the console. NOT retried (not idempotent). */
    script(name: string, ms = timeoutMs) {
      if (!/^[\w][\w.-]*\.ps1$/.test(name)) throw Error('guest name');
      must(ps('exit 0', ms), 'guest script readiness');
      const result = raw(`Set-Location ${dir}; & (Join-Path ${dir} '${name}')`, ms);
      if (result.status !== 0 && !result.timedOut && PRL_TRANSIENT.test((result.stderr ?? '') + '\n' + result.stdout))
        throw Error('guest script (prlctl transient, execution outcome unknown; not retried)');
      return must(result, 'guest script');
    },
    /** Arbitrary guest code — NOT retried (fail-closed: a transient answer may hide a half-run command). */
    exec(body: string, ms = timeoutMs) { return must(raw(`Set-Location ${dir}; ${body}`, ms), 'guest exec'); },
  };
}

/** A failed `prlctl status` is «unknown», never the last word of its error text (a «… suspended» failure is not a restore). */
const state = (run: PrlRun, vm: string) => {
  const r = run(['status', vm], 30_000);
  if (r.status !== 0 || r.timedOut) return 'unknown';
  return r.stdout.trim().split(/\s+/).at(-1) || 'unknown';
};
type Restore = { ok: boolean; state: string; switched: boolean; ms: number; unstuck?: string };
/** prlctl states that should pass in seconds; 12-17 06:16 «restoring» and 12-16 «suspending» stayed for tens of minutes. */
const STUCK = new Set(['suspending', 'restoring', 'resuming', 'pausing', 'stopping', 'starting', 'snapshoting', 'reverting']);

/** PRL-STUCK-RECOVER (RTCU 12-17): the HANDOFF-rtcu6 hand procedure as code — find the ONE prl_vm_app process of this VM (its
 *  command line names the VM's UUID or home path), kill exactly that PID, never by name. Zero or several candidates = no kill. */
export type PrlUnstick = (vm: string) => { killed: number | null; why: string };
export function prlUnstick(host: string, spawn: typeof spawnSync = spawnSync): PrlUnstick {
  const sh = (cmd: string) => host === 'local'
    ? spawn('sh', ['-c', cmd], { timeout: 30_000, encoding: 'utf8' })
    : spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, cmd], { timeout: 30_000, encoding: 'utf8' });
  return vm => {
    const info = prlRun(host, spawn)(['list', '-i', vm], 30_000);
    const id = /^ID:\s*\{?([0-9a-f-]{36})\}?/im.exec(info.stdout)?.[1];
    const home = /^Home:\s*(.+?)\/?\s*$/m.exec(info.stdout)?.[1];
    if (!id) return { killed: null, why: 'vm id unreadable' };
    const ps = sh('ps -axo pid=,command=');
    const rows = String(ps.stdout ?? '').split('\n').map(l => l.trim()).filter(l => /prl_vm_app/.test(l)
      && (l.toLowerCase().includes(id.toLowerCase()) || (!!home && l.includes(home))));
    if (rows.length !== 1) return { killed: null, why: `${rows.length} prl_vm_app candidates for ${id}` };
    const pid = Number(rows[0]!.split(/\s+/)[0]);
    if (!Number.isSafeInteger(pid) || pid <= 1) return { killed: null, why: 'pid unreadable' };
    const k = sh(`kill -9 ${pid}`);
    return k.status === 0 ? { killed: pid, why: `kill -9 ${pid} (prl_vm_app of ${id})` } : { killed: null, why: `kill ${pid} rc ${k.status}` };
  };
}

/** A shell command on the carrier (ssh BatchMode, or `sh -c` for 'local'). */
export type CarrierSh = (cmd: string) => { status: number | null; stdout: string };
export function carrierSh(host: string, spawn: typeof spawnSync = spawnSync): CarrierSh {
  return cmd => {
    const r = host === 'local'
      ? spawn('sh', ['-c', cmd], { timeout: 30_000, encoding: 'utf8' })
      : spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, cmd], { timeout: 30_000, encoding: 'utf8' });
    return { status: r.error ? null : r.status, stdout: String(r.stdout ?? '') };
  };
}

/** The VM's UUID (lowercase, no braces) from `prlctl list -i` — the lock key, so a name and its UUID are one VM. */
export function vmUuid(run: PrlRun, vm: string): string | null {
  const r = run(['list', '-i', vm], 30_000);
  if (r.status !== 0 || r.timedOut) return null;
  return /^ID:\s*\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?\s*$/im.exec(r.stdout)?.[1]?.toLowerCase() ?? null;
}

/** The lock owner's identity written next to the token: `<host>:<pid>` of the runner process (host charset kept shell-safe). */
export function prlLockOwnerRef(host = hostname(), pid = process.pid) { return `${host.replace(/[^\w.-]/g, '_')}:${pid}`; }
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** WIN-TEST-HOST-PARALLELS-REGISTER C2: one run per VM, whoever asks (receipt runner · scenario · fanout · vm-probe · another HQ).
 *  The lock lives ON THE CARRIER (`$HOME/<dir>/<vm uuid>` · one `mkdir` = the only atomic step) with an owner token ⊕ the owner's `<host>:<pid>`;
 *  release removes it only when the token is still ours. A lock older than ttlSec is reclaimed (PRL-CLONE-ADMIT-LOCK-SELF-HEAL · #47932) only when
 *  its owner is provably dead — recorded on THIS host and `kill -0` says the pid is gone — by an atomic rename guarded by the owner token. Any
 *  other stale lock (owner alive, on another host, or unrecorded) stays fail-closed: `prl-lock-stale` (the caller waits and the runner journal hands
 *  it to OP · `rm -rf` by hand after checking no run is alive). 'vm-busy' = the caller waits and never touches the snapshots. */
export function prlVmLock(t: { vm: string }, o: { run: PrlRun; sh: CarrierSh; dir: string; ttlSec: number; onIntent?: (lock: { id: string; token: string; dir: string }) => void }):
  { unlock: () => void; key: string } | { reason: 'vm-busy' | 'prl-lock-stale' | 'prl-lock-unreadable' | 'prl-vm-unknown' | 'prl-lock' } {
  if (!/^[\w.-]+$/.test(o.dir) || !Number.isSafeInteger(o.ttlSec) || o.ttlSec < 60) return { reason: 'prl-lock' };
  const id = vmUuid(o.run, t.vm);
  if (!id) return { reason: 'prl-vm-unknown' };
  const token = randomUUID();
  // Announce before the atomic mkdir: the supervisor can release even if the carrier call is interrupted.
  o.onIntent?.({ id, token, dir: o.dir });
  const acquire = () => {
    const r = o.sh(prlVmLockScript(o.dir, id, token, o.ttlSec, prlLockOwnerRef()));
    const word = r.stdout.trim().split(/\s+/).at(-1);
    return r.status !== 0 || !['got', 'busy', 'stale', 'unreadable'].includes(word ?? '') ? 'error' : word!;
  };
  let word = acquire();
  if (word === 'stale' && reclaimDeadOwner(o, id)) word = acquire();
  if (word === 'error') return { reason: 'prl-lock' };
  if (word === 'busy') return { reason: 'vm-busy' };
  if (word === 'stale') return { reason: 'prl-lock-stale' };
  if (word === 'unreadable') return { reason: 'prl-lock-unreadable' };
  return { key: id, unlock: () => { releasePrlVmLock(o.sh, { id, token, dir: o.dir }); } };
}
/** Release only the exact lock token issued to this run, including after its process dies. */
export function releasePrlVmLock(sh: CarrierSh, lock: { id: string; token: string; dir: string }): boolean {
  if (!/^[\w.-]+$/.test(lock.dir) || !/^[a-f0-9-]{36}$/.test(lock.id) || !/^[a-f0-9-]{36}$/.test(lock.token)) return false;
  const l = `"$HOME/${lock.dir}/${lock.id}"`;
  const result = sh(`if [ ! -e ${l} ]; then exit 0; fi; owner=$(cat ${l}/owner) || exit 1; [ "$owner" = ${lock.token} ] || exit 1; rm -rf ${l} || exit 1; [ ! -e ${l} ]`);
  return result.status === 0;
}
/** True when a stale lock's recorded owner (this host · pid gone) was removed. Never throws; any doubt = false (the lock stays). */
function reclaimDeadOwner(o: { sh: CarrierSh; dir: string; ttlSec: number }, id: string): boolean {
  const l = `"$HOME/${o.dir}/${id}"`;
  const r = o.sh(`printf '%s %s' "$(cat ${l}/owner 2>/dev/null)" "$(cat ${l}/pid 2>/dev/null)"`);
  const [tok, ref] = r.stdout.trim().split(/\s+/);
  const m = /^([\w.-]+):(\d{2,9})$/.exec(ref ?? '');
  if (r.status !== 0 || !tok || !/^[\w-]{8,64}$/.test(tok) || !m || m[1] !== prlLockOwnerRef().replace(/:\d+$/, '') || alive(Number(m[2]))) return false;
  const gone = `"$HOME/${o.dir}/${id}.reclaim.${randomUUID()}"`;
  // atomic: only the owner-token match ∧ still older than ttl moves the dir away; a lock someone re-took meanwhile is put back
  const w = o.sh(`[ "$(cat ${l}/owner 2>/dev/null)" = ${tok} ] || { echo changed; exit 0; }
[ -n "$(find ${l} -maxdepth 0 -mmin +${Math.ceil(o.ttlSec / 60)} 2>/dev/null)" ] || { echo changed; exit 0; }
mv ${l} ${gone} 2>/dev/null || { echo changed; exit 0; }
if [ "$(cat ${gone}/owner 2>/dev/null)" = ${tok} ]; then rm -rf ${gone}; echo reclaimed; else mv ${gone} ${l} 2>/dev/null; echo changed; fi`);
  return w.status === 0 && w.stdout.trim().split(/\s+/).at(-1) === 'reclaimed';
}
/** The acquire step alone (exported for the multi-process race proof): mkdir wins or reports busy/stale — it never moves or deletes. */
export function prlVmLockScript(dir: string, id: string, token: string, ttlSec: number, ownerRef?: string) {
  const l = `"$HOME/${dir}/${id}"`;
  const ref = ownerRef && /^[\w.-]+:\d+$/.test(ownerRef) ? ` && printf %s ${ownerRef} > ${l}/pid` : '';
  return `mkdir -p "$HOME/${dir}" || exit 3
if mkdir ${l} 2>/dev/null; then printf %s ${token} > ${l}/owner${ref} && echo got; exit 0; fi
# OP 12-18 r1f: never hide an error — a lock whose age cannot be read is «unreadable» (fail now), not «busy» (wait forever).
old=$(find ${l} -maxdepth 0 -mmin +${Math.ceil(ttlSec / 60)} 2>/dev/null); rc=$?
if [ ! -e ${l} ]; then echo busy; exit 0; fi
if [ $rc -ne 0 ]; then echo unreadable; exit 0; fi
if [ -n "$old" ]; then echo stale; else echo busy; fi`;
}

/** The base snapshot by NAME (`prlctl snapshot-list <vm> -j` · id → { name }). Exactly one match = its id. Never creates, deletes or
 *  switches anything — a missing base is OP's one-time job (the user's own snapshots stay untouched). */
export function baseSnapshot(run: PrlRun, vm: string, name: string): { id: string; date?: string } | { reason: 'prl-base-snapshot-missing' | 'prl-base-snapshot-ambiguous' | 'prl-snapshot-list' } {
  const r = run(['snapshot-list', vm, '-j'], 30_000);
  if (r.status !== 0 || r.timedOut) return { reason: 'prl-snapshot-list' };
  let list: Record<string, { name?: unknown; date?: unknown }>;
  try { list = JSON.parse(r.stdout.trim() || '{}'); } catch { return { reason: 'prl-snapshot-list' }; }
  if (!list || typeof list !== 'object' || Array.isArray(list)) return { reason: 'prl-snapshot-list' };
  const ids = Object.entries(list).filter(([, v]) => v && typeof v === 'object' && v.name === name).map(([id]) => id);
  if (!ids.length) return { reason: 'prl-base-snapshot-missing' };
  if (ids.length > 1 || !NAME.test(ids[0]!)) return { reason: 'prl-base-snapshot-ambiguous' };
  const date = list[ids[0]!]?.date;
  // Accept only an explicitly zoned timestamp, never guess the carrier's timezone.
  return typeof date === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(date) && Number.isFinite(Date.parse(date))
    ? { id: ids[0]!, date: new Date(date).toISOString() } : { id: ids[0]! };
}

/** Snapshot → resume → fn → snapshot again, whatever fn did. The VM ends stopped or suspended, matching the base, or the result says so. A VM stuck in a
 *  transitional state is unstuck once (exact PID) and switched again — the restore row names what was killed. */
export function restorePrlSnapshot(t: PrlTarget, run: PrlRun = prlRun(t.host), unstick?: PrlUnstick): Restore {
  const t0 = Date.now();
  let unstuck: string | undefined;
  let switched = run(['snapshot-switch', t.vm, '--id', t.snapshot], 120_000).status === 0;
  if (!switched && unstick && STUCK.has(state(run, t.vm))) {
    const u = unstick(t.vm); unstuck = u.why;
    if (u.killed !== null) switched = run(['snapshot-switch', t.vm, '--id', t.snapshot], 120_000).status === 0;
  }
  let now = state(run, t.vm);
  if (switched && now === 'running') { run(['suspend', t.vm], 120_000); now = state(run, t.vm); }
  return { ok: switched && ['stopped', 'suspended'].includes(now), state: now, switched, ms: Date.now() - t0, ...(unstuck ? { unstuck } : {}) };
}

// One policy table: thresholds are free-memory percentages, memory is in MiB.
const memoryPolicy = parse(readFileSync(join(policiesDir(), 'prl-adaptive-memory.yaml'), 'utf8')) as {
  tiers: { free: number; memoryMb: number; cpus: number }[]; suspend_free_percent: number;
};
if (!Array.isArray(memoryPolicy?.tiers) || !memoryPolicy.tiers.length ||
    !memoryPolicy.tiers.every((tier, i, rows) => Number.isSafeInteger(tier.free) && tier.free > 0 && tier.free <= 100 &&
      Number.isSafeInteger(tier.memoryMb) && tier.memoryMb > 0 && Number.isSafeInteger(tier.cpus) && tier.cpus > 0 &&
      (i === 0 || rows[i - 1]!.free > tier.free)) ||
    !Number.isSafeInteger(memoryPolicy.suspend_free_percent) || memoryPolicy.suspend_free_percent < 0 ||
    memoryPolicy.suspend_free_percent >= memoryPolicy.tiers.at(-1)!.free) throw Error('Invalid Parallels adaptive memory policy');
const PRL_MEMORY_TIERS = memoryPolicy.tiers;
const PRL_SUSPEND_FREE_PERCENT = memoryPolicy.suspend_free_percent;

// A failed or malformed carrier reading is not evidence that there is room to start.
export function prlHostFreePercent(sh: CarrierSh): number | null {
  const r = sh('memory_pressure -Q');
  if (r.status !== 0) return null;
  const match = /^System-wide memory free percentage:\s*(\d+(?:\.\d+)?)%\s*$/m.exec(r.stdout);
  if (!match) return null;
  const value = Number(match[1]);
  return value >= 0 && value <= 100 ? value : null;
}

// One lock per carrier, not per VM or account. Unknown ownership is never reclaimed automatically.
const ADAPTIVE_LOCK = '/tmp/elanous-prl-adaptive-memory.lock';
function adaptiveLock(carrier: CarrierSh): (() => boolean) | null {
  const token = randomUUID();
  const acquired = carrier(`# ELANOUS_ADAPTIVE_ACQUIRE\numask 077\nmkdir ${ADAPTIVE_LOCK} 2>/dev/null || { echo busy; exit 0; }\nprintf %s ${token} > ${ADAPTIVE_LOCK}/owner || exit 1\necho acquired`);
  if (acquired.status !== 0 || acquired.stdout.trim() !== 'acquired') return null;
  return () => {
    const released = carrier(`# ELANOUS_ADAPTIVE_RELEASE\n[ "$(cat ${ADAPTIVE_LOCK}/owner 2>/dev/null)" = ${token} ] || exit 1\nrm -f ${ADAPTIVE_LOCK}/owner && rmdir ${ADAPTIVE_LOCK} && echo released`);
    return released.status === 0 && released.stdout.trim() === 'released';
  };
}

// A carrier process is required: synchronous prlctl calls can block the caller's JS event loop.
// Unknown readings trigger suspension, never a fabricated zero. The lock stays held if the
// watcher cannot be stopped, so a delayed suspend cannot affect a subsequent run.
function startPressureWatch(carrier: CarrierSh, vm: string): boolean {
  const watch = carrier(`# ELANOUS_ADAPTIVE_WATCH_START
lock=${ADAPTIVE_LOCK}
swap() { sysctl -n vm.swapusage | awk '{ for (i=1;i<=NF;i++) if ($i == "used" && $(i+1) == "=") { v=$(i+2); if (v !~ /^[0-9]+([.][0-9]+)?[KMG]$/) exit 1; unit=substr(v,length(v)); n=substr(v,1,length(v)-1); if (unit=="G") n*=1024; if (unit=="K") n/=1024; print n; found=1; exit } } END { if (!found) exit 1 }'; }
base=$(swap) || exit 1
[ -n "$base" ] || exit 1
(
  echo ready > "$lock/watch-ready"
  prev=$base
  while [ ! -e "$lock/watch-stop" ]; do
    if [ -e "$lock/watch-active" ]; then
      f=$(memory_pressure -Q | awk -F: '/^System-wide memory free percentage:/ { gsub(/[ %\\t]/,"",$2); if ($2 ~ /^[0-9]+([.][0-9]+)?$/ && ($2+0) >= 0 && ($2+0) <= 100) { print $2; found=1 } } END { if (!found) exit 1 }') || f=unknown
      s=$(swap) || s=unknown
      if [ -e "$lock/watch-pressure" ] || [ "$f" = unknown ] || [ "$s" = unknown ] || awk -v f="$f" -v s="$s" -v p="$prev" 'BEGIN { exit !(f < ${PRL_SUSPEND_FREE_PERCENT} || s > p) }'; then
        echo pressure > "$lock/watch-pressure"
        prlctl suspend ${sh(vm)} >/dev/null 2>&1 || :
      fi
      [ "$s" = unknown ] || prev=$s
    fi
    sleep 1
  done
  echo done > "$lock/watch-done"
) </dev/null >/dev/null 2>&1 &
i=0
while [ ! -e "$lock/watch-ready" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i+1)); done
[ -e "$lock/watch-ready" ] && echo ready`);
  return watch.status === 0 && watch.stdout.trim() === 'ready';
}
function pressureWatchCommand(carrier: CarrierSh, action: 'activate' | 'stop'): 'ok' | 'pressure' | 'unknown' {
  const result = carrier(action === 'activate'
    ? `# ELANOUS_ADAPTIVE_WATCH_ACTIVATE\ntouch ${ADAPTIVE_LOCK}/watch-active && echo ok`
    : `# ELANOUS_ADAPTIVE_WATCH_STOP\ntouch ${ADAPTIVE_LOCK}/watch-stop || exit 1\ni=0\nwhile [ ! -e ${ADAPTIVE_LOCK}/watch-done ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i+1)); done\n[ -e ${ADAPTIVE_LOCK}/watch-done ] || exit 1\nif [ -e ${ADAPTIVE_LOCK}/watch-pressure ]; then result=pressure; else result=ok; fi\nrm -f ${ADAPTIVE_LOCK}/watch-{ready,active,stop,done,pressure} 2>/dev/null\n# POSIX sh has no brace expansion.\nrm -f ${ADAPTIVE_LOCK}/watch-ready ${ADAPTIVE_LOCK}/watch-active ${ADAPTIVE_LOCK}/watch-stop ${ADAPTIVE_LOCK}/watch-done ${ADAPTIVE_LOCK}/watch-pressure\necho "$result"`);
  return result.status === 0 && (result.stdout.trim() === 'ok' || result.stdout.trim() === 'pressure') ? result.stdout.trim() as 'ok' | 'pressure' : 'unknown';
}

function carrierCensus(run: PrlRun): 'host-vm-unknown' | 'host-vm-busy' | null {
  const census = run(['list', '-a', '-j'], 30_000);
  let states: unknown;
  if (census.status === 0 && !census.timedOut) {
    try { states = JSON.parse(census.stdout); } catch { /* Fail closed on malformed output. */ }
  }
  if (!Array.isArray(states) || states.length === 0 || states.some(row => !row || typeof row.status !== 'string' || !['stopped', 'suspended', 'running', 'paused'].includes(row.status.toLowerCase()))) return 'host-vm-unknown';
  return states.some(row => ['running', 'paused'].includes(row.status.toLowerCase())) ? 'host-vm-busy' : null;
}

/** `sh` = the shell of a test carrier of ours: one guest at a time, memory by policy, and a watch that suspends the guest under pressure.
 *  `null` = the Mac of a person: other guests may run there, its guest keeps the memory its owner gave it, and work that is already inside a
 *  snapshot may go back to it and on again. */
export async function withSnapshot<T>(t: PrlTarget, run: PrlRun, fn: () => Promise<T>, unstick?: PrlUnstick, beforeStart?: () => boolean, sh: CarrierSh | null = carrierSh(t.host)) {
  if (!sh) return withLockedSnapshot(t, run, fn, unstick, beforeStart, null);
  const unlock = adaptiveLock(sh);
  if (!unlock) {
    const before: Restore = { ok: false, state: 'unknown', switched: false, ms: 0 };
    return { error: 'host-lock-unavailable', before, restore: before } as const;
  }
  // Snapshot switching may itself start a guest: check before touching the snapshot.
  const census = carrierCensus(run);
  if (census) {
    const before: Restore = { ok: false, state: 'unknown', switched: false, ms: 0 };
    return { error: unlock() ? census : 'host-lock-release', before, restore: before } as const;
  }
  let result: Awaited<ReturnType<typeof withLockedSnapshot<T>>>;
  try { result = await withLockedSnapshot(t, run, fn, unstick, beforeStart, sh); }
  catch (error) {
    const before: Restore = { ok: false, state: 'unknown', switched: false, ms: 0 };
    result = { error: error instanceof Error ? error.message : String(error), before, restore: before };
  }
  if ('error' in result && result.error === 'host-pressure-watch-unknown') return result;
  if (!['stopped', 'suspended'].includes(result.restore.state)) return result;
  if (!unlock()) return { error: 'host-lock-release', before: result.before, restore: result.restore } as const;
  return result;
}

async function withLockedSnapshot<T>(t: PrlTarget, run: PrlRun, fn: () => Promise<T>, unstick: PrlUnstick | undefined, beforeStart: (() => boolean) | undefined, sh: CarrierSh | null) {
  let unstuck: string | undefined;   // any unstick of this run (before or after fn) stays on the final restore row
  const back = (): Restore => {
    const r = restorePrlSnapshot(t, run, unstick);
    if (r.unstuck) unstuck = unstuck ? `${unstuck} · ${r.unstuck}` : r.unstuck;
    return { ...r, ...(unstuck ? { unstuck } : {}) };
  };
  const before = back();
  if (!before.switched) return { error: 'snapshot-switch', before, restore: before } as const;
  if (!before.ok) return { error: 'snapshot-state', before, restore: before } as const;
  if (beforeStart) {
    let allowed = false;
    try { allowed = beforeStart() === true; } catch { /* Unknown is not permission to start. */ }
    if (!allowed) return { error: 'pre-start', before, restore: back() } as const;
  }
  if (sh) {
    // A census can reject an already-running guest, but is not an atomic carrier-wide lock.
    const census = carrierCensus(run);
    if (census) return { error: census, before, restore: before } as const;
    const free = prlHostFreePercent(sh);
    const tier = free === null ? undefined : PRL_MEMORY_TIERS.find(row => free >= row.free);
    if (!tier) return { error: 'host-memory-unavailable', before, restore: before } as const;
    // A suspended VM contains saved RAM; never change its configuration here.
    if (before.state === 'stopped') {
      if (state(run, t.vm) !== 'stopped') return { error: 'vm-not-stopped', before, restore: before } as const;
      const configured = run(['set', t.vm, '--memsize', String(tier.memoryMb), '--cpus', String(tier.cpus)], 30_000);
      if (configured.status !== 0 || configured.timedOut) return { error: 'vm-configure', before, restore: before } as const;
    } else {
      const info = run(['list', '-i', '-j', t.vm], 30_000);
      let memoryMb: number | null = null;
      let cpus: number | null = null;
      if (info.status === 0 && !info.timedOut) {
        try {
          const rows = JSON.parse(info.stdout);
          const hw = Array.isArray(rows) && rows.length === 1 ? rows[0]?.Hardware : null;
          const raw = hw?.memory?.size;
          const match = typeof raw === 'string' ? /^(\d+)\s*mb$/i.exec(raw) : null;
          if (match) memoryMb = Number(match[1]);
          const rawCpus = hw?.cpu?.cpus;
          if ((typeof rawCpus === 'number' || (typeof rawCpus === 'string' && /^\d+$/.test(rawCpus))) && Number.isSafeInteger(Number(rawCpus))) cpus = Number(rawCpus);
        } catch { /* Unknown configuration is not permission to resume. */ }
      }
      // Saved RAM cannot be resized. A different tier must wait for an explicitly stopped VM.
      if (memoryMb !== tier.memoryMb || cpus !== tier.cpus)
        return { error: 'suspended-memory-unavailable', before, restore: before } as const;
    }
    if (!startPressureWatch(sh, t.vm)) return { error: 'host-pressure-watch-unknown', before, restore: before } as const;
    // Measure once more after setup, immediately before the start/resume decision.
    const fresh = prlHostFreePercent(sh);
    if (fresh === null || PRL_MEMORY_TIERS.find(row => fresh >= row.free) !== tier) {
      const stopped = pressureWatchCommand(sh, 'stop');
      return { error: stopped === 'unknown' ? 'host-pressure-watch-unknown' : 'host-memory-changed', before, restore: before } as const;
    }
  }
  let value: T | undefined;
  let failure: string | undefined;
  try {
    if (sh && pressureWatchCommand(sh, 'activate') !== 'ok') failure = 'host-pressure-watch-activate';
    else if (run([before.state === 'stopped' ? 'start' : 'resume', t.vm], 120_000).status !== 0 && state(run, t.vm) !== 'running') failure = 'resume';
    else value = await fn();
  } catch (error) { failure = error instanceof Error ? error.message : String(error); }
  const pressure = sh ? pressureWatchCommand(sh, 'stop') : 'ok';
  if (pressure === 'unknown') {
    run(['suspend', t.vm], 120_000);
    return { error: 'host-pressure-watch-unknown', before, restore: before } as const;
  }
  const restore = back();
  if (pressure === 'pressure') return { error: 'host-memory-pressure', before, restore } as const;
  if (failure) return { error: failure, before, restore } as const;
  return { value: value as T, before, restore } as const;
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const ps1 = (text: string) => Buffer.concat([BOM, Buffer.from(text, 'utf8')]);

/** ScenarioTransport for a Parallels guest. The UIA runner runs directly in the logged-in session
 *  (`--current-user`), so no scheduled task, password or elevation is involved. */
export function prlctlTransport(o: { run: PrlRun; vm: string; dir: string; timeoutMs: number;
  config: (steps: unknown[], settings?: DeploySettings) => unknown; python: string;
  /** PRL-TRANSPORT-DEPLOY-RETRY: files through the dedicated share · transient retry for idempotent calls · ready settle count ·
   *  guest paths that must not be visible (the carrier's home share). */
  share?: CarrierShare; retry?: ExecRetry; settle?: number; denyGuestPaths?: readonly string[]; sleep?: (ms: number) => void }): ScenarioTransport {
  const g = guest(o.run, o.vm, o.timeoutMs, undefined, { share: o.share, retry: o.retry, settle: o.settle, sleep: o.sleep });
  let ids: string[] = [];
  let ended = true;
  return {
    async deploy(steps, settings) {
      ids = steps.map(s => s.id);
      await g.ready();
      g.mkdir();
      if (o.share && o.denyGuestPaths?.length && g.visible(o.denyGuestPaths)) throw Error('home share visible in guest');
      g.put('uia_runner.py', readFileSync(resolve(import.meta.dir, '../../scripts/win-scenario/uia_runner.py')));
      g.put('scenario.json', Buffer.from(JSON.stringify(o.config(steps, settings))));
    },
    async *run() {
      ended = false;
      try {
        g.exec(`$env:PYTHONUTF8='1'; & '${o.python}' -I -u (Join-Path ${g.dir} 'uia_runner.py') *> (Join-Path ${g.dir} 'runner.log')`);
        ended = true;
      } finally {
        for (const id of ids) {
          let line: string;
          try { line = g.get(id + '.step.json').toString('utf8').trim(); } catch { break; }
          yield line;
          if (JSON.parse(line).result !== 'pass') break;
        }
      }
    },
    async stop() {
      // The guest call came back: the runner it waited for is over. Otherwise (timeout, lost answer) look for it in the guest.
      if (ended) return true;
      const mine = `@(Get-CimInstance Win32_Process -ErrorAction Stop | ? { $_.Name -like 'py*' -and $_.CommandLine -like '*eln-prl-${g.id}*uia_runner.py*' })`;
      try {
        g.exec(`$ErrorActionPreference = 'Stop'; ${mine} | % { Stop-Process -Id $_.ProcessId -Force }; Start-Sleep -Milliseconds 500; if (${mine}.Count) { exit 1 }`);
        ended = true;
      } catch { /* not confirmed */ }
      return ended;
    },
    // ps1-encoding: not-ps1 preserve fetched guest artifact bytes
    async fetch(files) { for (const file of files) writeFileSync(join(o.dir, file), g.get(file), { mode: 0o600 }); },
  };
}

/** Smallest real-machine scene: no installer, no Python. PowerShell facts plus one screen frame. */
const PROBE_PS1 = `$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$cv = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
$wg = try { (& winget --version) -join '' } catch { $null }
$facts = [ordered]@{
  ps = $PSVersionTable.PSVersion.ToString(); edition = $PSVersionTable.PSEdition
  build = [int]$cv.CurrentBuild; ubr = $cv.UBR; display = $cv.DisplayVersion
  arch = $env:PROCESSOR_ARCHITECTURE; pwsh7 = [bool](Get-Command pwsh -ErrorAction SilentlyContinue)
  winget = $wg; win11 = ([int]$cv.CurrentBuild -ge 22000); culture = (Get-Culture).Name
}
try {
  # PowerShell 5.1 is not DPI aware: without this the frame is only the top-left of a scaled screen.
  Add-Type -Namespace Eln -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [void][Eln.Dpi]::SetProcessDPIAware()
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
  $gfx = [Drawing.Graphics]::FromImage($bmp); $gfx.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
  $bmp.Save((Join-Path (Get-Location) 'probe.png'), [Drawing.Imaging.ImageFormat]::Png); $facts.frame = $true; $facts.frame_size = "$($b.Width)x$($b.Height)"
} catch { $facts.frame = $false }
[IO.File]::WriteAllText((Join-Path (Get-Location) 'probe.json'), ($facts | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
`;

export async function vmProbe(t: PrlTarget, dir: string, run: PrlRun = prlRun(t.host), timeoutMs = 120_000,
  opts: { retry?: ExecRetry; share?: CarrierShare; settle?: number; denyGuestPaths?: readonly string[]; carrier?: CarrierSh } = {}) {
  const steps: { step: string; ms: number }[] = [];
  const timed = <T>(step: string, fn: () => T) => { const t0 = Date.now(); const v = fn(); steps.push({ step, ms: Date.now() - t0 }); return v; };
  const base = t.snapshot.startsWith('{') ? { id: t.snapshot } : baseSnapshot(run, t.vm, t.snapshot);
  if ('reason' in base) throw Error(base.reason);
  const out = await withSnapshot({ ...t, snapshot: base.id }, run, async () => {
    const g = guest(run, t.vm, timeoutMs, undefined, opts);
    const t0 = Date.now(); await g.ready(); steps.push({ step: 'ready', ms: Date.now() - t0 });
    timed('mkdir', () => g.mkdir());
    if (opts.share && opts.denyGuestPaths?.length && g.visible(opts.denyGuestPaths)) throw Error('home share visible in guest');
    timed('put', () => g.put('probe.ps1', ps1(PROBE_PS1)));
    timed('script', () => g.script('probe.ps1'));
    const facts = timed('get', () => JSON.parse(g.get('probe.json').toString('utf8')));
    // ps1-encoding: not-ps1 writes probe.png
    if (facts.frame) writeFileSync(join(dir, 'probe.png'), timed('frame', () => g.get('probe.png')), { mode: 0o600 });
    return facts as Record<string, unknown>;
  }, undefined, undefined, opts.carrier ?? carrierSh(t.host));
  // A probe without its screen frame proves nothing about the desktop: no frame = fail, not pass.
  const framed = 'value' in out && (out.value as Record<string, unknown>).frame === true;
  const result = { result: 'value' in out && out.restore.ok && framed ? 'pass' : 'fail', target: { vm: t.vm, snapshot: t.snapshot },
    steps, ...out };
  // ps1-encoding: not-ps1 writes probe-run.json
  writeFileSync(join(dir, 'probe-run.json'), JSON.stringify(result, null, 1), { mode: 0o600 });
  return result;
}
