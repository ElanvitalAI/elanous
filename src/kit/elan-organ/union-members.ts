import { executeBodies, isExecuteMember, openExecuteMember, type ExecuteHandoffPorts, type ExecuteMemberOpen } from './execute-handoff.js';
import { randomUUID } from 'node:crypto';
import { createFleetPool, loadFleetPoolPolicy, type BodyFact, type BodyKind, type FleetPoolPorts,
  type PoolEnvelope, type PoolNotification } from '../../worker/fleet-pool.js';
import type { LiveElanEnd, LiveElanHandle, LiveElanRequest, LiveOrganDeps } from './live.js';

/** Admission belongs to the isolation ladder; this adapter never infers permission from goal text.
 * Runtime bindings supply real body facts and open only the body acknowledged by fleet-pool.
 * The port keeps the in-flight workspace/ladder implementation out of the captain. */
export interface UnionMemberPorts {
  execute?: ExecuteHandoffPorts;
  world: Pick<FleetPoolPorts, 'bodies' | 'account' | 'store' | 'now'>;
  admit(req: LiveElanRequest): Omit<PoolEnvelope, 'taskId' | 'description' | 'prompt'>;
  open: ExecuteMemberOpen;
  record(row: Record<string, unknown>): void;
}

/** One pool per captain run, shared by every member. Failure recovery stays in driveLiveOrgan. */
export function unionMemberStart(ports: UnionMemberPorts): LiveOrganDeps['start'] {
  const policy = loadFleetPoolPolicy();
  const failed = new Map<string, Set<BodyKind>>();
  const pending = new Map<string, {
    req: LiveElanRequest; keys: readonly string[]; end?: LiveElanEnd;
    opened: (value: Awaited<ReturnType<LiveOrganDeps['start']>>) => void;
    finish: (value: LiveElanEnd) => void; done: Promise<LiveElanEnd>;
  }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const pool = createFleetPool({ captain: randomUUID(), policy,
    deliver(note: PoolNotification) {
      const entry = pending.get(note.taskId);
      if (!entry) return;
      if (!note.ok && note.body !== 'none') {
        for (const key of entry.keys) {
          const kinds = failed.get(key) ?? new Set<BodyKind>();
          kinds.add(note.body); failed.set(key, kinds);
        }
      }
      ports.record({ kind: 'union.member.receipt', organ: entry.req.organ, slot: entry.req.lease, ...note });
      entry.opened({ refused: note.summary, busy: false }); // No-op if a body already opened.
      entry.finish(note.ok && entry.end ? entry.end : { verdict: 'failed', reason: note.summary, artifacts: [] });
      pending.delete(note.taskId);
      if (!pending.size && timer) { clearInterval(timer); timer = undefined; }
    },
    ports: { ...ports.world,
      event: event => ports.record({ ...event, kind: `union.member.${event.kind}` }),
      async run(env, body, ctx) {
        const entry = pending.get(env.taskId)!;
        const handle = await (isExecuteMember(entry.req)
          ? openExecuteMember(entry.req, body, ctx.signal, ports.open, ports.execute, ports.record)
          : ports.open(entry.req, body, ctx.signal));
        if ('refused' in handle) return { ok: false, output: handle.refused };
        const abort = () => handle.stop?.('Union member cancelled');
        ctx.signal.addEventListener('abort', abort, { once: true });
        if (ctx.signal.aborted) abort();
        entry.opened({ ...handle, body: `${body.kind === 'in-process' ? 'subagent' : body.kind}:${handle.elan}`,
          host: body.host, done: entry.done, stop: reason => pool.cancel(reason, env.taskId) });
        ports.record({ kind: 'union.member.hired', organ: entry.req.organ, slot: entry.req.lease,
          taskId: env.taskId, body: body.kind, bodyId: body.id, host: body.host });
        const heartbeat = setInterval(ctx.heartbeat, Math.min(policy.tickS, policy.leaseTtlS / 2) * 1000);
        const stopHeartbeat = () => clearInterval(heartbeat);
        ctx.signal.addEventListener('abort', stopHeartbeat, { once: true });
        if (ctx.signal.aborted) stopHeartbeat();
        try {
          const end = await handle.done;
          entry.end = end;
          return { ok: end.verdict === 'done', output: end.reason };
        } finally { stopHeartbeat(); ctx.signal.removeEventListener('abort', stopHeartbeat); ctx.signal.removeEventListener('abort', abort); }
      },
    },
  });
  return async req => {
    const requested = ports.admit(req);
    const admission = isExecuteMember(req)
      ? { ...requested, isolationLevel: 'L3' as const, bodies: requested.bodies?.filter(kind => executeBodies.includes(kind)) } : requested;
    // Explicit eligible bodies are mandatory: absent admission must never grant a write-capable subagent.
    if (!admission.bodies?.length) return { refused: 'Union member isolation admission is missing', permanent: true };
    const keys = req.units.map(u => JSON.stringify([req.organ, u.id]));
    const bodies = admission.bodies.filter(kind => !keys.some(k => failed.get(k)?.has(kind)));
    if (!bodies.length) return { refused: 'No eligible body remains after member failure', permanent: true };
    const taskId = randomUUID();
    if (!bodies.includes('in-process')) ports.record({ kind: 'union.member.promotion', organ: req.organ,
      slot: req.lease, taskId, from: 'subagent', eligible: bodies,
      reason: keys.some(k => failed.get(k)?.has('in-process')) ? 'member-failed' : 'isolation-admission' });
    let finish!: (value: LiveElanEnd) => void;
    const done = new Promise<LiveElanEnd>(resolve => { finish = resolve; });
    const opened = new Promise<Awaited<ReturnType<LiveOrganDeps['start']>>>(resolve => {
      pending.set(taskId, { req, keys, opened: resolve, finish, done });
    });
    const launch = pool.launch({ ...admission, bodies, taskId, description: req.lease, prompt: req.goal }, taskId);
    if (!launch.accepted) {
      pending.delete(taskId);
      return { refused: launch.reason, permanent: true };
    }
    if (pending.size && !timer) timer = setInterval(() => pool.tick(), policy.tickS * 1000);
    return opened;
  };
}
