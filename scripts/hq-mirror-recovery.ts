// HQ-MIRROR-AND-ALERT-SEND-RECOVERY: observe durable incident/events; judge policy + fresh ledger facts;
// heal bounded copies, remeasure before closing, hand unresolved incidents to OP.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { acquireTickLock } from '../src/kit/tick-lock/index.js';
import type { HostFact } from '../src/kit/resource-facts/types.js';

export function recoveryPolicy(raw: any) {
  const p = raw.mirror.recovery;
  const bounded = (key: string) => {
    const [value, min, max] = p[key];
    if (![value, min, max].every(Number.isFinite) || min <= 0 || max < min) throw new Error(`Invalid mirror policy: ${key}`);
    return Math.min(max, Math.max(min, value));
  };
  return { attempts: bounded('attempts'), timeoutMs: bounded('timeout_ms'), scheduledMs: bounded('scheduled_ms'), notifyMs: bounded('notify_ms'), backoffMs: bounded('backoff_ms'),
    maxBackoffMs: bounded('max_backoff_ms'), loadRatio: bounded('load_ratio'), overloadChecks: bounded('overload_checks'),
    nice: bounded('nice'), idleSeconds: bounded('idle_seconds'), factsMs: bounded('facts_ms'), tags: p.standby_tags as string[] };
}
type Policy = ReturnType<typeof recoveryPolicy>;
type Delivery = { sent?: boolean; attempts: number; next: number; reason?: string };
type Incident = { id: string; closed?: boolean; target: string; attempts: number; next: number; overloaded: number; loadAt?: string; lastCopy?: string; op: Delivery; ceo: Delivery };
export type RecoveryDeps = {
  now(): number; age(): number | null; hosts(): readonly HostFact[]; target(): string;
  copy(host: string, timeoutMs: number): Promise<{ code: number; reason: string }>;
  send(args: string[]): { code: number; err: string; out?: string };
};
const read = <T>(path: string, fallback: T): T => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw e; } };

/** Same entry used by status --alert and synthetic scenes. A PID-fenced lease serializes overlapping ticks. */
export async function recoverMirror(dir: string, targetMin: number, p: Policy, d: RecoveryDeps) {
  mkdirSync(dir, { recursive: true });
  const lock = acquireTickLock(dir, new Date(d.now()), { staleMs: Infinity });
  if (lock.held) return 'busy';
  const file = join(dir, 'incident.json');
  const record = (event: string, data: unknown) => appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ at: d.now(), event, data }) + '\n');
  const save = (s: Incident) => { writeFileSync(file + '.tmp', JSON.stringify(s)); renameSync(file + '.tmp', file); };
  try {
    let s = read<Incident | null>(file, null);
    let age = d.age();
    if ((!s || s.closed) && age !== null && age <= targetMin && (!s || (s.op.sent && (!s.ceo.attempts || s.ceo.sent)))) return 'healthy';
    if (!s || (s.closed && (age === null || age > targetMin))) {
      s = { id: String(d.now()), target: d.target(), attempts: 0, next: 0, overloaded: 0, op: { attempts: 0, next: 0 }, ceo: { attempts: 0, next: 0 } };
      save(s); record('opened', { id: s.id, age });
    }
    const hosts = d.hosts().filter(h => h.source === 'ledger' && !h.hq && !h.preemptible && (!h.paid || h.paidApproved)
      && (!h.state || h.state === 'active') && (h.host === s!.target || p.tags.some(t => h.tags?.includes(t)))); // health «standby» = an idle device (12-22: a Windows test host was picked)
    const fresh = (h: HostFact) => { const elapsed = d.now() - Date.parse(h.loadAt ?? h.factsAt ?? ''); return elapsed >= 0 && elapsed <= p.factsMs; };
    const ready = hosts.filter(h => ['ready', 'standby'].includes(h.registryHealth ?? '') && fresh(h) && h.ncpu && h.load1 != null);
    const available = ready.filter(h => h.load1! / h.ncpu! < p.loadRatio);
    const current = ready.find(h => h.host === s!.target);
    if (current && (current.loadAt ?? current.factsAt) !== s.loadAt) {
      s.overloaded = current.load1! / current.ncpu! >= p.loadRatio ? s.overloaded + 1 : 0;
      s.loadAt = current.loadAt ?? current.factsAt;
    }
    const lost = hosts.length > 0 && hosts.every(h => h.registryHealth === 'down' && fresh(h));
    const deliver = (key: 'op' | 'ceo', args: string[], fallback?: string[]) => {
      const delivery = s![key];
      if (delivery.sent || d.now() < delivery.next) return;
      delivery.attempts++;
      delivery.next = d.now() + Math.min(p.maxBackoffMs, p.backoffMs * 2 ** Math.min(delivery.attempts - 1, 20));
      save(s!);
      let r = d.send(args);
      if (key === 'op' && r.code === 0) {
        let receipt; try { receipt = JSON.parse(r.out?.trim().split('\n').at(-1) ?? '{}'); } catch {}
        if (typeof receipt?.mailId !== 'number') r = { code: 1, err: 'missing OP mail receipt' };
      }
      if (r.code !== 0) {
        delivery.reason = r.err || `exit=${r.code}`;
        record('send-failed', { id: s!.id, channel: key, reason: delivery.reason });
        if (fallback) r = d.send(fallback);
      }
      delivery.sent = r.code === 0;
      if (!delivery.sent) { delivery.reason = r.err || `exit=${r.code}`; record('send-failed', { id: s!.id, channel: `${key}-fallback`, reason: delivery.reason }); }
      else record('sent', { id: s!.id, channel: key });
      save(s!);
    };
    const body = () => `[hq-mirror incident ${s!.id}] Target ${s!.target}; mirror age ${age ?? 'unknown'}m, limit ${targetMin}m; ${s!.closed ? 'closed' : 'still open'}; `
      + (s!.attempts ? `recovery copy ${s!.attempts} of ${p.attempts}: ${s!.lastCopy}` : `no recovery copy ran${s!.lastCopy ? `: ${s!.lastCopy}` : ''}`) + '.';
    const tellOp = () => deliver('op', ['fed', 'health', 'post', 'escalate', '--id', `hq-mirror-${s.id}`, '--json', '--from', 'GUARDIAN', '--to', 'OP', '--subject', `hq-mirror-${s.id}`, '--class', 'hq-backup', '--severity', 'P1', '--owner', 'GUARDIAN', '--due', `${targetMin}m`, '--body', body()],
      ['msg', 'post', '--origin-key', `fh-mail:hq-mirror-${s.id}`, '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'coord', '--body', body()]);
    if (lost && !s.closed) deliver('ceo', ['notify', '--kind', 'ops-alert', `[incident] Standby lost entirely. ${body()}`]); // notify owns transport fallback + CEO floor
    if (!s.closed && (age === null || age > targetMin) && s.attempts < p.attempts && d.now() >= s.next) {
      if (!current || s.overloaded >= p.overloadChecks) {
        const other = available.find(h => h.host !== s!.target);
        if (other) { record('retargeted', { from: s.target, to: other.host }); s.target = other.host; s.overloaded = 0; }
      }
      if (available.some(h => h.host === s!.target)) {
        s.attempts++; s.next = d.now() + p.backoffMs; save(s);
        const result = await d.copy(s.target, p.timeoutMs);
        record('copy', { id: s.id, target: s.target, ...result });
        // the copier names the step that failed first on a line of its own; later steps may have failed because of it
        const step = result.reason.split('\n').find(l => l.startsWith('step='));
        s.lastCopy = result.code === 0 ? 'done' : `failed (exit ${result.code}) ${step ?? (result.reason.trim().replace(/\s+/gu, ' ').slice(-400) || 'without a reason')}`;
        if (result.code !== 0) s.next = d.now() + Math.min(p.maxBackoffMs, p.backoffMs * 2 ** (s.attempts - 1));
      } else { s.lastCopy ??= 'waiting, no measured standby below the load limit'; record('deferred', { id: s.id, reason: 'No measured eligible standby below load limit' }); }
    }
    age = d.age(); // A successful child exit alone never closes an incident.
    if (!s.closed && age !== null && age <= targetMin) { s.closed = true; record('closed', { id: s.id, age }); }
    save(s);
    tellOp(); // after the copy: 12-22 every mail said «recovery attempts 0», because it was written a minute before the first try
    return `${s.closed ? 'recovered' : 'unresolved'}:${s.op.sent ? 'notified' : 'send-failed'}`;
  } finally { lock.release(); }
}

/** The copier's whole local process group is bounded, including rsync/ssh grandchildren. */
export function boundedCopy(script: string, env: NodeJS.ProcessEnv, timeoutMs: number, event = 'mirror-recovery', forward = false): Promise<{ code: number; reason: string }> {
  return new Promise(resolve => {
    const child = spawn('/bin/bash', [script, 't1', '--event', event], { env: { ...env, HQ_BACKUP_SUPERVISED: '1' }, detached: true, stdio: ['ignore', forward ? 'inherit' : 'ignore', 'pipe'] });
    let tail = ''; let stepLine: string | null = null; let lineBuf = ''; let timedOut = false;
    child.stderr.on('data', b => {
      const chunk = String(b);
      tail = (tail + chunk).slice(-2000);
      if (stepLine === null) {
        lineBuf += chunk;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop()!;
        const found = lines.find(l => l.startsWith('step='));
        if (found !== undefined) { stepLine = found; lineBuf = ''; }
        else if (lineBuf.length > 16384 && !lineBuf.startsWith('step=')) lineBuf = '';
      }
    });
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid!, 'SIGKILL'); } catch {} }, timeoutMs);
    child.on('error', e => { clearTimeout(timer); resolve({ code: 1, reason: String(e) }); });
    child.on('close', code => {
      clearTimeout(timer);
      if (stepLine === null && lineBuf.startsWith('step=')) stepLine = lineBuf;
      const reason = stepLine !== null && !tail.split('\n').includes(stepLine) ? (tail ? `${stepLine}\n${tail}` : stepLine) : tail;
      resolve({ code: code ?? 1, reason: timedOut ? 'copy-time-budget-exceeded' : reason });
    });
  });
}

if (import.meta.main) {
  const raw = Bun.YAML.parse(readFileSync(process.env.HQ_CHAIN_POLICY ?? join(import.meta.dir, '../graphs/policies/hq-backup-chain.yaml'), 'utf8')) as any;
  const p = recoveryPolicy(raw);
  if (process.argv[2] === '--copy') {
    const result = await boundedCopy(join(import.meta.dir, 'hq-survival-backup.sh'), process.env, p.scheduledMs, process.argv[3] || 'scheduled', true);
    if (result.reason) console.error(result.reason);
    process.exitCode = result.code;
  } else console.log(`${p.nice} ${p.idleSeconds}`);
}
