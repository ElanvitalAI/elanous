// MISSION-TAKES-THE-NEW-KEY. S: HQ replaces a spot's relay key every hour. Q: on 12-23 three missions ended with «brain relay unauthorized» 8 to 64
// seconds after that, while other bodies went on: may a mission die of a renewal? A: no. It reads its copy again, once for a request, and goes on.
// Observation: the `rekey` line and HQ's refusal. Decision: HQ's lease ledger alone. Recovery: the new copy; a key taken back stays refused.
// Real: the mission worker, its own key port, the relay client, the leased copy and HQ's judgement of a spot key. Fake: the machines and the brain.
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { spotKeyOf } from '../../../llm/brain-relay/spot-key.js';
import type { StaticLeaseRecord } from '../../../secret/static-lease.js';
import { staticLeaseCopyPath } from '../../../secret/static-lease-consumer.js';
import type { SimWorldScenario } from '../types.js';
import { withZaiLease } from './relay-spare-key-expired.js';

type Edge = 'renewed' | 'taken-back' | 'taken-back-after-renewal';
const HOST = 'sim-spot', PEER = '100.64.0.9', NAME = 'ELANOUS_BRAIN_RELAY_TOKEN', CACHE = NAME.toLowerCase(), HOUR = 3_600_000;
const FIRST = 'esk_first', SECOND = 'esk_second';
const backend = { id: 'agy', enabled: true, route: 'agy', payer: 'agy', maxSessions: 1 };
const relayPolicy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy'], backends: { agy: backend },
  spotKey: { backends: ['agy'], ttlMs: 2 * HOUR, notice: { maxBytes: 1, perMin: 1, askMs: 1, adviceMs: 1 } } };

export async function missionOverARenewal(root: string, edge: Edge) {
  const home = join(root, 'home'), cwd = join(root, 'work'), out = join(root, 'result');
  mkdirSync(home, { recursive: true }); mkdirSync(cwd, { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: root, ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_MISSION_RELAY_HOST: HOST };
  for (const args of [['init', '-q'], ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty'], ['update-ref', 'refs/remotes/origin/main', 'HEAD']]) {
    const r = Bun.spawnSync(['git', ...args], { cwd, env, stderr: 'pipe' });
    if (!r.success) throw new Error(r.stderr.toString());
  }
  const lease = (key: string, more: object = {}) => ({ leaseId: 'sl_sim', id: 'brain-relay', target: HOST, targetType: 'host', issuedAt: new Date(Date.now() - HOUR).toISOString(),
    expiresAt: new Date(Date.now() + HOUR).toISOString(), ttlMs: 2 * HOUR, spotKey: { sha256: createHash('sha256').update(key).digest('hex'), backends: ['agy'] }, ...more }) as unknown as StaticLeaseRecord;
  let ledger = lease(FIRST);
  const fleet = { workers: [{ host: HOST, market: 'spot', state: 'ready', tailnetIp: PEER }] } as never;
  const asked: { key: string; opened: boolean }[] = [], closed: boolean[] = [];
  let rekeys = 0;
  const before = process.env[NAME];
  delete process.env[NAME]; // the mission reads its leased copy, never a key of this machine
  try {
    return await withZaiLease(home, Date.now() + HOUR, async () => {
      const copy = staticLeaseCopyPath(realpathSync(home), CACHE);
      writeFileSync(copy, FIRST, { mode: 0o600 });
      const store = createMissionOutStore(root);
      const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: 'Look and answer.', deliverable: 'document', outputPath: join(root, 'internal'), targetOutputPath: out });
      const hq = (async (input, init) => {
        const key = String(new Headers(init?.headers).get('authorization')).replace(/^Bearer /, '');
        const opened = spotKeyOf(key, PEER, relayPolicy, [ledger], fleet, Date.now()) !== null;
        if (String(input).endsWith('/close')) { closed.push(opened); return opened ? Response.json({ parkedEnded: 0 }) : Response.json({}, { status: 401 }); }
        asked.push({ key, opened });
        if (!opened) return Response.json({ error: { code: 'unauthorized', status: 401, retryable: false } }, { status: 401 });
        const first = asked.length === 1;
        // HQ replaces the key while the mission's first command runs
        if (first) {
          const now = new Date().toISOString();
          if (edge !== 'taken-back') writeFileSync(copy, SECOND, { mode: 0o600 });
          ledger = edge === 'renewed' ? lease(SECOND) : lease(edge === 'taken-back' ? FIRST : SECOND, { revokedAt: now });
        }
        const event = first ? { type: 'tool_call', id: 'look', name: 'RunShell', args: { command: 'git status' } } : { type: 'text', delta: 'The answer.' };
        return new Response([{ admitted: { ref: 'agy:sim' } }, { event }, { done: true }].map(x => JSON.stringify(x)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      }) as typeof fetch;
      await runMissionOutWorker(root, record.missionId, undefined, { relay: { env, relayPolicy, slotsDir: join(root, 'slots'), sleep: async () => {},
        relay: { url: () => 'http://hq.invalid', fetch: hq, sleep: async () => {}, log: event => { if (event === 'rekey') rekeys++; } } } });
      const end = store.read(record.missionId);
      return { status: end?.status, unauthorized: !!end?.error?.includes('unauthorized'), keys: asked.map(a => `${a.key === FIRST ? 'first' : a.key === SECOND ? 'second' : 'other'} ${a.opened ? 'opened' : 'refused'}`), rekeys, closedWithALiveKey: closed.at(-1) ?? null };
    }, CACHE, 'brain-relay');
  } finally { if (before === undefined) delete process.env[NAME]; else process.env[NAME] = before; }
}

const CASES: Record<Edge, { title: string; want: Awaited<ReturnType<typeof missionOverARenewal>> }> = {
  renewed: { title: 'A mission whose relay key was replaced while its command ran takes the new one and ends its work',
    want: { status: 'completed', unauthorized: false, keys: ['first opened', 'first refused', 'second opened'], rekeys: 1, closedWithALiveKey: true } },
  'taken-back': { title: 'A key that HQ took back stays refused, and the copy is read again only once for the request',
    want: { status: 'failed', unauthorized: true, keys: ['first opened', 'first refused', 'first refused'], rekeys: 1, closedWithALiveKey: false } },
  'taken-back-after-renewal': { title: 'A new copy whose lease was taken back opens nothing either',
    want: { status: 'failed', unauthorized: true, keys: ['first opened', 'first refused', 'second refused'], rekeys: 1, closedWithALiveKey: false } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Edge[]).map(edge => ({ id: `MISSION-KEY-${edge.toUpperCase()}`, title: CASES[edge].title,
  async run(ctx) {
    const r = await missionOverARenewal(join(ctx.universeRoot, edge), edge), want = CASES[edge].want;
    ctx.recorder.event('mission-key', r as never);
    return JSON.stringify(r) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason: 'a renewal ended a mission, or a key taken back was served', diff: JSON.stringify({ r, want }) };
  } }));
