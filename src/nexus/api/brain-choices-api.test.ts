// CANVAS-NODE-BODY-BRAIN feed — proof in a test-universe daemon (routeRequest in-process · state root = a temp config dir):
//   GET /v1/brain/choices → roles = the host-registry role axis (no host name) · models = the LLM catalog's active route
//   names · brainRoles = brain-door.yaml roles · Auto = the brain door's answer for a door role, or `routed: null` + why.
//   ⊕ seeded synthetic doors → the PWA's own merge + fold resolver show exactly the door's pick / refusal / absence.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { resetUserConfig } from '../../user-config.js';
import { hostRoleValues } from '../../loop-agent/v3/agent-ports.js';
import { loadLlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { NexusEventBus } from './event-bus.js';
import { routeRequest } from './http-server.js';
import { brainChoices, type BrainChoicesWire } from './brain-choices-api.js';
import { AUTO_POLICY_LABEL, mergeBodyBrainChoices, resolveNodeBodyBrain, type BrainChoicesFeed } from '../../../apps/pwa/src/components/workflows/node-body-brain.js';
import type { BrainChoice } from '../../kit/brain-door/index.js';

const OWNER = 'owner-token-brain-choices';
const dirs: string[] = [];
afterEach(() => {
  resetUserConfig();
  resetElanousConfigDir();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function daemon() {
  const dir = mkdtempSync(join(tmpdir(), 'brain-choices-api-'));
  dirs.push(dir);
  setElanousConfigDir(dir);
  resetUserConfig();
  writeFileSync(join(dir, 'config.json'), JSON.stringify({}));
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: OWNER, noAuth: false } };
  return async (path: string, token: string | null = OWNER): Promise<Response> => {
    const headers: Record<string, string> = { 'sec-fetch-site': 'cross-site' };
    if (token) headers.authorization = `Bearer ${token}`;
    return (await routeRequest(new Request(`http://ops.test${path}`, { method: 'GET', headers }), opts, {} as never, null, createDevProxyRuntimeRef()))!;
  };
}

describe('in-process daemon — GET /v1/brain/choices', () => {
  test('roles · models · door roles come from their one home each; unknown role → routed null with why; auth', async () => {
    const send = daemon();
    const res = await send('/v1/brain/choices');
    expect(res.status).toBe(200);
    const body = await res.json() as BrainChoicesWire;
    expect(body.roles).toEqual([...(hostRoleValues() ?? [])]);
    const routeNames = new Set(loadLlmCatalog().models.flatMap((m) => m.routes.map((r) => r.name)));
    expect(body.models).not.toEqual([]);
    expect(body.models.every((m) => routeNames.has(m))).toBe(true);
    expect(body.brainRoles).not.toEqual([]);
    expect(body.role).toBeNull();
    expect(body.routed).toBeNull();
    expect(body.routedWhy).toContain('정책 기본');

    const unknown = await (await send('/v1/brain/choices?role=agent')).json() as BrainChoicesWire;
    expect(unknown.routed).toBeNull();
    expect(unknown.routedWhy).toContain('agent');

    // a door role: the door answers (a pick or a refusal) — never a model the door did not name
    const role = body.brainRoles[0]!;
    const asked = await (await send(`/v1/brain/choices?role=${role}`)).json() as BrainChoicesWire;
    expect(asked.role).toBe(role);
    if (asked.routed) expect(asked.routed.ok ? typeof asked.routed.why === 'string' : typeof asked.routed.refused === 'string').toBe(true);
    else expect(asked.routedWhy).toBeTruthy();

    expect((await send('/v1/brain/choices', null)).status).toBe(401);
    expect((await send('/v1/brain/choices?role=Bad%20Role')).status).toBe(400);
  }, 60_000); // 출처: 내부 문서 `WORKFLOW-CANVAS` §6 — the live door reads its facts once on a loaded host
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SIM_SEEDS = 120;
describe(`sim — ${SIM_SEEDS} seeded synthetic doors → daemon payload → PWA merge → fold`, () => {
  test('the fold shows the door pick and why, its refusal, or «Auto (정책 기본)» with the feed why — never a guessed model', () => {
    let pass = 0;
    const seen = { picked: 0, refused: 0, notRole: 0, thrown: 0, contextWins: 0 };
    for (let seed = 1; seed <= SIM_SEEDS; seed++) {
      const r = rng(seed);
      const roles = ['build', 'review', 'gpu'].filter(() => r() < 0.8);
      const models = ['route-a', 'route-b', 'route-c'].filter(() => r() < 0.7);
      const brainRoles = ['implement', 'review', 'hand-easy'];
      const mode = Math.floor(r() * 4);
      const role = mode === 2 ? 'agent' : brainRoles[Math.floor(r() * brainRoles.length)]!;
      const pickId = models[0] ?? 'route-z';
      const ask = (q: string): BrainChoice => {
        if (mode === 3) throw new Error('door down');
        return mode === 0
          ? { ok: true, role: q, host: 'h', id: pickId, provider: 'p', model: 'm', billing: 'subscription', account: null, why: `seed ${seed} cold window`, skipped: [], failoverLeft: 3 }
          : { ok: false, role: q, host: 'h', refused: `seed ${seed} all out`, skipped: [], allOut: true };
      };
      const wire = brainChoices(role, { roles: () => roles, models: () => models, brainRoles: () => brainRoles, ask });
      const useContext = r() < 0.2;
      const context = useContext ? { routed: { ok: true as const, id: 'ctx-route', why: 'caller says' } } : undefined;
      const offered = mergeBodyBrainChoices(context, wire as BrainChoicesFeed);
      const v = resolveNodeBodyBrain({ node: { id: `n${seed}` }, routed: offered.routed, routerAbsentWhy: offered.routerAbsentWhy });
      let ok = JSON.stringify(offered.roles) === JSON.stringify(roles) && JSON.stringify(offered.models) === JSON.stringify([...models].sort());
      if (useContext) { seen.contextWins++; ok &&= v.brain.routed === 'ctx-route' && v.brain.why === 'caller says'; }
      else if (mode === 0) { seen.picked++; ok &&= v.brain.routed === pickId && v.brain.label === `Auto → ${pickId}` && v.brain.why === `seed ${seed} cold window`; }
      else if (mode === 1) { seen.refused++; ok &&= v.brain.routed === null && v.brain.label === AUTO_POLICY_LABEL && v.brain.why === `seed ${seed} all out`; }
      else { if (mode === 2) seen.notRole++; else seen.thrown++; ok &&= v.brain.routed === null && v.brain.label === AUTO_POLICY_LABEL && (v.brain.why ?? '').length > 0 && wire.routed === null; }
      expect({ seed, ok }).toEqual({ seed, ok: true });
      if (ok) pass++;
    }
    expect(pass).toBe(SIM_SEEDS);
    for (const k of Object.keys(seen) as Array<keyof typeof seen>) expect(seen[k]).toBeGreaterThan(0);
    console.log(`brain-choices sim: seeds ${SIM_SEEDS} · pass ${pass} · ${JSON.stringify(seen)}`);
  });

  test('an unreadable registry or catalog = empty list ⊕ a problems line (Auto only), not a guess', () => {
    const w = brainChoices(null, { roles: () => null, models: () => { throw new Error('catalog gone'); }, brainRoles: () => [], ask: () => { throw new Error('unused'); } });
    expect(w.roles).toEqual([]);
    expect(w.models).toEqual([]);
    expect(w.problems.length).toBe(2);
  });
});
