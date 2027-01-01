// RELAY-POOL-SEATS: what the relay admits, what it says and how many processes its pool starts are one number.
import { expect, test } from 'bun:test';
import { AcpLlmPool, defaultPoolPolicy } from '../acp-llm/pool.js';
import { ACP_LLM_BACKENDS } from '../acp-llm/backends.js';
import { RelayAdmission } from './admission.js';
import { acpLlmPoolFor, disposeAcpLlmPools } from '../acp-llm/pool-registry.js';
import { fitSeats, seatPools } from './seats.js';
import { RELAY_OFF, type RelayPolicy } from './policy.js';

const policy = (agy: number, claude = 2): RelayPolicy => ({ ...RELAY_OFF, enabled: true, order: ['agy', 'codex', 'claude'], backends: Object.fromEntries(
  Object.entries({ agy, codex: 3, claude }).map(([id, maxSessions]) => [id, { id, route: id, payer: id, maxSessions, enabled: true }])) });
const pool = (workers: number) => ({ workers, memoryCapMb: 2048 });
const seats = (p: RelayPolicy) => Object.fromEntries(Object.values(p.backends).map(b => [b.id, b.maxSessions]));

test('the seats of the ledger stand while memory holds them · a brain without a pool keeps its own', () => {
  expect(seats(fitSeats(policy(16), { agy: pool(3), claude: pool(0) }, 64 * 1024))).toEqual({ agy: 16, codex: 3, claude: 2 });
});

test('a host short of memory gets fewer seats, and the relay says the smaller number', () => {
  const p = fitSeats(policy(16), { agy: pool(3), claude: pool(0) }, 5 * 1024);
  expect(seats(p)).toEqual({ agy: 5, codex: 3, claude: 1 });
  expect(new RelayAdmission(p).snapshot().find(s => s.backend === 'agy')!.max).toBe(5);
  expect(seats(fitSeats(policy(16), { agy: pool(0), claude: pool(0) }, 0))).toMatchObject({ agy: 1, claude: 1 });
});

const SEATS = 3; // not-policy: scene size

test('the pool starts as many processes as it has seats: the fourth conversation gets one, and a waiting one starts when seats are added', async () => {
  let started = 0;
  const agent = () => { started++; return { alive: true, pid: started, start: async () => {}, stop: async () => {}, whenExited: () => new Promise(() => {}) } as never; };
  const p = new AcpLlmPool({ ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never }, { createAgent: agent, policy: { ...defaultPoolPolicy(), maxWorkers: SEATS } } as never);
  const held = await Promise.all([p.lease(), p.lease(), p.lease()]);
  expect(held).toHaveLength(3);
  const fourth = p.lease();
  await Promise.resolve();
  expect(p.stats()).toMatchObject({ busy: 3, waiting: 1 });
  p.resize(4);
  await fourth;
  expect(p.stats()).toMatchObject({ workers: 4, busy: 4, waiting: 0 });
  p.resize(2);
  void p.lease().catch(() => {});
  await Promise.resolve();
  expect(p.stats()).toMatchObject({ workers: 4, waiting: 1 });
  await p.dispose();
});

test('fewer seats: busy processes finish their turn and stop, so the smaller number holds when the work comes back', async () => {
  let started = 0;
  const agent = () => { started++; return { alive: true, pid: null, start: async () => {}, stop: async () => {}, whenExited: () => new Promise(() => {}) } as never; };
  const p = new AcpLlmPool({ ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never }, { createAgent: agent, policy: { ...defaultPoolPolicy(), maxWorkers: SEATS + 1 } } as never);
  const held = await Promise.all(Array.from({ length: SEATS + 1 }, () => p.lease()));
  p.resize(SEATS - 1);
  expect(p.stats()).toMatchObject({ busy: SEATS + 1 });
  for (const l of held) l.release({ healthy: true } as never);
  await Bun.sleep(1);
  expect(p.stats()).toMatchObject({ workers: SEATS - 1, busy: 0 });
  for (let i = 0; i < SEATS + 1; i++) void p.lease().catch(() => {});
  await Bun.sleep(1);
  expect(p.stats()).toMatchObject({ busy: SEATS - 1, waiting: 2 });
  p.resize(1);
  await p.dispose();
  const idle = new AcpLlmPool({ ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never }, { createAgent: agent, policy: { ...defaultPoolPolicy(), maxWorkers: SEATS } } as never);
  for (const l of await Promise.all([idle.lease(), idle.lease()])) l.release({ healthy: true } as never);
  await Bun.sleep(1);
  idle.resize(1);
  expect(idle.stats()).toMatchObject({ workers: 1 });
  await idle.dispose();
});

test('the live relay policy sizes the real pools', async () => {
  const fitted = seatPools(policy(5, 4));
  expect(acpLlmPoolFor('agy').policy.maxWorkers).toBe(fitted.backends.agy!.maxSessions);
  expect(acpLlmPoolFor('claude').policy.maxWorkers).toBe(fitted.backends.claude!.maxSessions);
  await disposeAcpLlmPools();
});

test('a pool with a store of its own starts every process with it, keeps the first name, and other pools keep the usual store', async () => {
  const seen: (readonly string[])[] = [], agent = (o: { backendSpec?: { args: readonly string[] } }) => { seen.push(o.backendSpec!.args); return { alive: true, pid: null, start: async () => {}, stop: async () => {}, whenExited: () => new Promise(() => {}) } as never; };
  const pool = (id: 'agy' | 'claude') => new AcpLlmPool({ ...ACP_LLM_BACKENDS[id], spec: async () => ({ id, command: 'true', args: ['acp'] }) as never }, { createAgent: agent as never, policy: { ...defaultPoolPolicy(), maxWorkers: SEATS } });
  const relay = pool('agy'), plain = pool('agy'), claude = pool('claude');
  expect(() => relay.keepStore('../elsewhere')).toThrow('not a store name');
  relay.keepStore('oneoff-2026-12-29'); relay.keepStore('oneoff-2026-12-30'); claude.keepStore('oneoff-2026-12-29');
  await relay.lease(); await relay.lease(); await plain.lease(); plain.keepStore('oneoff-2026-12-29'); await plain.lease(); await claude.lease();
  expect(seen).toEqual([['acp', '--app_data_dir=oneoff-2026-12-29'], ['acp', '--app_data_dir=oneoff-2026-12-29'], ['acp'], ['acp'], ['acp']]);
  for (const p of [relay, plain, claude]) await p.dispose();
});

test('the relay names its store by the day it started, from the policy', async () => {
  const kept: string[] = [], real = AcpLlmPool.prototype.keepStore; AcpLlmPool.prototype.keepStore = function (name) { kept.push(name); };
  try { seatPools(policy(5, 4)); } finally { AcpLlmPool.prototype.keepStore = real; await disposeAcpLlmPools(); }
  expect(kept).not.toEqual([]); for (const name of kept) expect(name).toMatch(/^antigravity-oneoff-\d{4}-\d{2}-\d{2}$/u);
});
