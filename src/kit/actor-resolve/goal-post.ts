// Goal posts are signals. This slice resolves roles and records candidates; it does not start an organ.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../../storage/file-lock.js';
import { loadElanLedgerPolicy, rxPath, rxRow } from '../elan-ledger/index.js';
import { appendLine } from '../elan-ledger/rx.js';
import { readPrescriptions } from '../mail-door/cos-prescriptions.js';
import { appendGenesisRequest, genesisRequestRow, resolveActor, type ActorResolvePolicy, type ElanCaps, type RoleQuery, type Vital } from './index.js';

type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const word = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`goal-post: ${field} required`);
  return v.trim();
};
const list = (v: unknown, field: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`goal-post: invalid ${field}`);
  return v.map(x => String(x).trim());
};
interface GoalPost { key: string; goal: string; deadline: string; kpi: { name: string; target: number }; routes: string[]; roles: RoleQuery[] }
function parsePost(v: Obj): GoalPost {
  const key = word(v.key, 'key'); const goal = word(v.goal, 'goal');
  const deadline = word(v.deadline, 'deadline');
  if (!Number.isFinite(Date.parse(deadline))) throw new Error('goal-post: invalid deadline');
  if (!object(v.kpi) || typeof v.kpi.target !== 'number' || !Number.isFinite(v.kpi.target)) throw new Error('goal-post: invalid kpi');
  const kpi = { name: word(v.kpi.name, 'kpi.name'), target: v.kpi.target };
  if (!Array.isArray(v.roles) || !v.roles.length) throw new Error('goal-post: roles required');
  const seen = new Set<string>();
  const roles = v.roles.map((value): RoleQuery => {
    if (!object(value)) throw new Error('goal-post: invalid role');
    const role = word(value.role, 'role');
    if (seen.has(role)) throw new Error(`goal-post: duplicate role ${role}`);
    seen.add(role);
    const verbs = list(value.verbs, 'verbs'); const domains = list(value.domains, 'domains');
    const kpis = list(value.kpis, 'kpis'); const doors = list(value.doors, 'doors');
    if (!verbs.length && !domains.length && !kpis.length && !doors.length) throw new Error(`goal-post: empty role ${role}`);
    return { role, goal, verbs, domains, kpis, doors };
  });
  return { key, goal, deadline, kpi, routes: list(v.routes, 'routes'), roles };
}

/** A broken line is an error, never an empty goal queue or successful recruitment. */
function readRows(path: string): Obj[] {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return text.split('\n').filter(line => line.trim()).map((line, i) => {
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new Error(`goal-post: invalid ledger line ${i + 1}`); }
    if (!object(value)) throw new Error(`goal-post: invalid ledger line ${i + 1}`);
    return value;
  });
}

/** At expiry the KPI has no measurement in this pipeline. Ask OP to connect it; never report a miss or a success as measured. */
function escalateUnmeasured(stateRoot: string, post: GoalPost, now: Date): void {
  const policy = loadElanLedgerPolicy();
  const owner = policy.rx.successionTail[0]; const deputy = policy.rx.successionTail.find(x => x !== owner);
  if (!owner || !deputy) throw new Error('goal-post: escalation requires distinct owners');
  const file = rxPath(stateRoot, 'op', {}, policy);
  const id = `goal-deadline:${JSON.stringify(post.key)}`;
  const rx = rxRow({ id, elan: 'actor-resolve', kpi: post.kpi.name, symptom: `goal deadline reached: ${post.goal} · KPI unmeasured`,
    actor: owner, door: policy.unmeasured.door, due: post.deadline, verify: `${post.kpi.name} measured`, succession: [deputy] }, now, policy);
  mkdirSync(dirname(file), { recursive: true });
  withFileLockSync(`${file}.lock`, () => {
    if (readPrescriptions(file).some(row => row.id === id)) return;
    appendLine(file, { ...rx, owner, deputy, dueAt: rx.due, missed: 0 });
  }, { breakDeadHolder: true });
}

/** Each resolved role is an idempotent signal. A missing role remains eligible for a later tick. */
export function recruitGoalPosts(stateRoot: string, policy: ActorResolvePolicy, elans: readonly ElanCaps[], now: Date, vital: (address: string) => Vital): { resolved: number; gaps: number; expired: number } {
  if (!Number.isFinite(now.getTime())) throw new Error('goal-post: invalid clock');
  const path = join(stateRoot, policy.ledger);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.goal-recruit.lock`, () => {
    const posts = readRows(path).filter(r => r.t === 'signal' && r.topic === 'goal-post').map(parsePost);
    const keys = new Set<string>();
    for (const post of posts) {
      if (keys.has(post.key)) throw new Error(`goal-post: duplicate key ${post.key}`);
      keys.add(post.key);
    }
    const report = { resolved: 0, gaps: 0, expired: 0 };
    for (const post of posts) {
      if (Date.parse(post.deadline) <= now.getTime()) { escalateUnmeasured(stateRoot, post, now); report.expired++; continue; }
      for (const q of post.roles) {
        const key = `goal-recruitment:${JSON.stringify([post.key, q.role])}`;
        if (readRows(path).some(r => r.t === 'signal' && r.key === key)) continue;
        const resolution = resolveActor(q, elans, vital, policy);
        const selected = resolution.candidates[0];
        if (!selected) {
          const row = genesisRequestRow(resolution, now, policy);
          const request: typeof row.request & { goal_key: string } = { ...row.request, goal_key: post.key };
          appendGenesisRequest(stateRoot, { ...row, key: `${policy.genesis.topic}:post:${encodeURIComponent(post.key)}:${encodeURIComponent(q.role)}:${now.toISOString().slice(0, 10)}`,
            request }, policy);
          report.gaps++; continue;
        }
        const row = { t: 'signal', key, at: now.toISOString(), receptor: 'actor-resolve', topic: 'goal-recruitment', entity: q.role,
          change: `role ${q.role} resolved for ${post.goal}`, severity: 'info', confidence: 1, evidence_url: null, published: null,
          routes: [...new Set([...post.routes, selected.address])], recruitment: { goal_key: post.key, role: q.role, actor: selected.address,
            fit: selected.fit, kpi: post.kpi, deadline: post.deadline } };
        withFileLockSync(`${path}.lock`, () => {
          const rows = readRows(path);
          if (rows.some(r => r.t === 'signal' && r.key === key)) return;
          const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
          appendFileSync(path, `${text && !text.endsWith('\n') ? '\n' : ''}${JSON.stringify(row)}\n`);
          report.resolved++;
        }, { breakDeadHolder: true });
      }
    }
    return report;
  }, { breakDeadHolder: true });
}
