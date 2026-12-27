import { oldFormText } from '../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { openSeat } from '../els/seat-open.js';
import type { ElsResult } from '../els/core.js';
import type { ElsRequest } from '../els/server.js';
import { runTuiSelfRestartOnStaleBuild } from '../index.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from '../kit/incident/index.js';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { kpiReadings } from '../loop-agent/v3/listed.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { clearSessionProvider, parseSessionProvider, setSessionProvider } from '../tui-client/session-provider.js';
import {
  HAND_MODEL_ENFORCE_BY,
  loadHandModelEnforcePolicy,
  readHandModelEnforceReceipts,
} from './hand-model-enforce.js';
import {
  HAND_MODEL_ENFORCE_INCIDENT_DOMAIN,
  handModelEnforceSnapshotPath,
  runHandModelEnforceTick,
} from './hand-model-enforce-tick.js';
import { readSeatModelDirective, writeSeatModelDirective } from './model-by-difficulty.js';

const REPO = resolve(import.meta.dir, '../..');

const fakePick = (tier: string) =>
  tier === 'hard'
    ? { provider: 'zhipu', model: 'or-neon', account: 'subscription', via: 'fallback-1', reasons: [] }
    : { provider: 'zhipu', model: 'or-glm', account: 'subscription', via: 'fallback-1', reasons: [] };

const makeIncidentIo = (stateRoot: string, notices: IncidentNotice[]): IncidentIo => {
  const loaded = loadIncidentPolicy();
  if (!loaded.policy) throw new Error(loaded.error ?? 'missing incident policy');
  return {
    stateRoot,
    policy: loaded.policy,
    domain: HAND_MODEL_ENFORCE_INCIDENT_DOMAIN,
    notify(n) {
      notices.push(n);
    },
  };
};

describe('runHandModelEnforceTick — guardian 5-minute sweep, KPI snapshot, and OP incident lifecycle', () => {
  test('writes hand-model-enforce.json KPI snapshot, switches eln tab, deduplicates OP cards, and resolves on convergence', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hme-tick-'));
    try {
      const root = join(dir, 'root');
      const stateRoot = join(dir, 'state');
      const notices: IncidentNotice[] = [];
      const io = makeIncidentIo(stateRoot, notices);
      const t1 = new Date('2026-12-01T10:00:00.000Z');
      const longSince = t1.getTime() - (loadHandModelEnforcePolicy().longTurnCardMs + 120_000);

      writeSeatModelDirective(root, {
        seat: 'HAND-07',
        cell: 'CELL-7',
        tier: 'medium',
        provider: 'xai',
        model: 'terra-xl',
        score: 1,
        reasons: ['fixture'],
        by: 'model-by-difficulty',
        at: '2026-12-01T09:00:00.000Z',
      });

      const panesTick1 = [
        { seat: 'HAND-07', kind: 'eln', model: 'terra-xl', status: { state: 'IDLE', since: t1.getTime() - 10_000 } },
        { seat: 'HAND-08', kind: 'eln', model: 'terra-xl', status: { state: 'WORKING', since: longSince } },
        { seat: 'HAND-CC-1', kind: 'claude', model: 'sol-mini' },
        { seat: 'HAND-AGY-5', kind: 'other', command: ['agy', '--effort', 'high'] },
        { seat: 'OP', kind: 'eln', model: 'terra-xl' },
      ];

      const r1 = await runHandModelEnforceTick({
        stage: 'live',
        now: t1,
        root,
        stateRoot,
        panes: panesTick1,
        usedShare: () => 0.2,
        claudeLaunchModel: 'opus',
        pick: fakePick as unknown as typeof import('./model-by-difficulty.js')['pickHandModel'],
        incidentIo: io,
      });

      expect(r1.outcome).toBe('ok');
      expect(r1.outOfPolicy).toBe(3);
      expect(r1.switches).toBe(1);
      expect(r1.cards).toBe(2);
      expect(r1.raised).toBe(2);
      expect(r1.resolved).toBe(0);
      expect(readSeatModelDirective(root, 'HAND-07')?.model).toBe('or-glm');
      expect(readSeatModelDirective(root, 'HAND-07')?.by).toBe(HAND_MODEL_ENFORCE_BY);
      expect(readHandModelEnforceReceipts(root)).toHaveLength(1);
      expect(existsSync(handModelEnforceSnapshotPath(stateRoot))).toBe(true);

      const snap1 = JSON.parse(readFileSync(handModelEnforceSnapshotPath(stateRoot), 'utf8')) as { outOfPolicy: number };
      expect(snap1.outOfPolicy).toBe(3);

      // Guardian KPI reading sees breach (3 > 0) before convergence
      const guardian = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'guardian')).compiled!;
      const kpi1 = kpiReadings(guardian, name =>
        name === 'hand-model-enforce.json' ? JSON.parse(readFileSync(handModelEnforceSnapshotPath(stateRoot), 'utf8')) : null,
      ).find(k => k.name === 'out_of_policy_model_tabs');
      expect(kpi1).toMatchObject({ name: 'out_of_policy_model_tabs', value: 3, ok: false });

      // Tick 2: same card seats stay open without raising duplicate incidents
      const t2 = new Date(t1.getTime() + 5 * 60_000);
      const r2 = await runHandModelEnforceTick({
        stage: 'live',
        now: t2,
        root,
        stateRoot,
        panes: [
          { seat: 'HAND-07', kind: 'eln', model: 'or-glm' },
          { seat: 'HAND-08', kind: 'eln', model: 'terra-xl', status: { state: 'WORKING', since: longSince } },
          { seat: 'HAND-CC-1', kind: 'claude', model: 'sol-mini' },
          { seat: 'HAND-AGY-5', kind: 'other', command: ['agy', '--effort', 'high'] },
        ],
        usedShare: () => 0.2,
        claudeLaunchModel: 'opus',
        pick: fakePick as unknown as typeof import('./model-by-difficulty.js')['pickHandModel'],
        incidentIo: io,
      });
      expect(r2.outOfPolicy).toBe(2);
      expect(r2.raised).toBe(0);
      expect(readIncidents(io).filter(i => i.state !== 'resolved')).toHaveLength(2);

      // Tick 3: all tabs converged -> outOfPolicy = 0 and both OP incidents resolved
      const t3 = new Date(t2.getTime() + 5 * 60_000);
      const r3 = await runHandModelEnforceTick({
        stage: 'live',
        now: t3,
        root,
        stateRoot,
        panes: [
          { seat: 'HAND-07', kind: 'eln', model: 'or-glm' },
          { seat: 'HAND-08', kind: 'eln', model: 'or-glm' },
          { seat: 'HAND-CC-1', kind: 'claude', model: 'opus' },
          { seat: 'HAND-AGY-5', kind: 'other', command: ['agy', '--effort', 'high'] },
        ],
        usedShare: () => 0.2,
        claudeLaunchModel: 'opus',
        pick: fakePick as unknown as typeof import('./model-by-difficulty.js')['pickHandModel'],
        incidentIo: io,
      });
      expect(r3.outOfPolicy).toBe(0);
      expect(r3.resolved).toBe(2);
      expect(readIncidents(io).filter(i => i.state !== 'resolved')).toHaveLength(0);

      const kpi3 = kpiReadings(guardian, name =>
        name === 'hand-model-enforce.json' ? JSON.parse(readFileSync(handModelEnforceSnapshotPath(stateRoot), 'utf8')) : null,
      ).find(k => k.name === 'out_of_policy_model_tabs');
      expect(kpi3).toMatchObject({ name: 'out_of_policy_model_tabs', value: 0, ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CORE D18 — guardian supervises hand-model-enforce trigger and recipe', () => {
  test('agent.yaml supervises <-> hand-model-enforce.yaml primary + valid recipe', () => {
    const agent = parse(readFileSync(join(REPO, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')) as {
      policies: Record<string, unknown>;
      supervises?: Array<{ graph: string; kpis: string[] }>;
      kpis: Array<{ name: string; from?: { file?: string; path?: string } }>;
    };
    const graphText = oldFormText(readFileSync(join(REPO, 'graphs/triggers/hand-model-enforce.yaml'), 'utf8'), join(REPO, 'graphs/triggers/hand-model-enforce.yaml'));
    const graph = parse(graphText) as { graph_id: string; supervisors: Array<{ ref: string; role: string }> };
    const recipes = parse(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, unknown>;

    expect(agent.policies.out_of_policy_model_tabs_max).toBe(0);
    expect(agent.kpis.find(k => k.name === 'out_of_policy_model_tabs')?.from).toEqual({
      file: 'hand-model-enforce.json',
      path: 'outOfPolicy',
    });
    expect(agent.supervises?.find(r => r.graph === 'hand-model-enforce')?.kpis).toEqual(['out_of_policy_model_tabs']);
    expect(graph.graph_id).toBe('hand-model-enforce');
    expect(graph.supervisors.map(s => `${s.ref} ${s.role}`)).toEqual(['loop:guardian@1 primary']);
    expect(parseGraphTemplateYaml(graphText, 'hand-model-enforce.yaml').errors).toEqual([]);
    expect(recipes['hand-model-enforce-tick']).toBeDefined();
  });
});

describe('new tab launch & update-seat start on supply-plan model', () => {
  test('els seat HAND-07 starts on supply-plan provider/model when undeclared in federation.yaml', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hme-seat-open-'));
    try {
      const state = join(root, 'seat-state');
      mkdirSync(state);
      mkdirSync(join(root, 'seats', 'HAND-07'), { recursive: true });
      mkdirSync(join(root, '.elanous'));
      writeFileSync(
        join(root, '.elanous', 'federation.yaml'),
        `version: 1\nroot: ${root}\nseats:\n  OP: { runtime: eln }\n  HAND-07: { runtime: eln }\nspaces:\n  HQ: { coordinator: OP, seats: [HAND-07] }\n`,
      );
      const requests: ElsRequest[] = [];
      const fakeEls = async (r: ElsRequest): Promise<ElsResult> => {
        requests.push(r);
        return r.op === 'ls'
          ? { exitCode: 0, message: '{"panes":[],"workspaces":[]}' }
          : { exitCode: 0, message: '{"pane":"p1"}' };
      };
      const result = await openSeat('HAND-07', state, fakeEls, {
        supplyModel: () => ({ provider: 'zhipu', model: 'or-glm' }),
      });
      expect(result.exitCode).toBe(0);
      expect(requests[1]).toMatchObject({
        op: 'new',
        title: 'HAND-07',
        command: ['eln', '--provider', 'zhipu', '--model', 'or-glm'],
        uniqueSeat: 'HAND-07',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('update-seat restart: a hand on a paid brain switches onto the supply plan · an ACP claude brain is kept', async () => {
    const paid = 'hme-restart-hand-paid';
    const acp = 'hme-restart-hand-acp';
    setSessionProvider(paid, parseSessionProvider('openrouter', 'z-ai/glm-5.3'));
    setSessionProvider(acp, parseSessionProvider('auto', 'claude:claude-sonnet-5-5'));
    const spawned: (readonly string[])[] = [];
    const run = (sessionId: string, args: string[]) => runTuiSelfRestartOnStaleBuild({
      scriptPath: '/opt/elanous.mjs', args, migrateSessionId: sessionId, seat: 'HAND-L3',
      supplyPlanProvider: () => ({ provider: 'openai-codex', model: 'gpt-6-luna' }),
      stale: () => ({ stale: false, reason: 'current' }), owned: () => ({ sessionId, at: Date.now() }),
      liveActiveSessionId: () => sessionId, sessionExists: () => true, globalLatestSessionId: () => null,
      retireCurrentTui: () => {}, spawnChild: async (_cmd, argv) => { spawned.push(argv); return 0; }, log: () => {},
    });
    try {
      expect((await run(paid, ['--provider', 'openrouter', '--model', 'z-ai/glm-5.3'])).outcome).toBe('relaunch');
      expect(spawned[0]).toEqual(['/opt/elanous.mjs', '--provider', 'openai-codex', '--model', 'gpt-6-luna', '--resume', paid]);
      expect((await run(acp, ['--model', 'claude:claude-sonnet-5-5'])).outcome).toBe('relaunch');
      expect(spawned[1]).toContain('claude:claude-sonnet-5-5');
      expect(spawned[1]).not.toContain('gpt-6-luna');
    } finally {
      clearSessionProvider(paid);
      clearSessionProvider(acp);
    }
  });

  test('update-seat restart keeps a hand codex brain and the OP session provider intact', async () => {
    const sessionHand = 'hme-restart-hand-s1';
    const sessionOp = 'hme-restart-op-s1';
    setSessionProvider(sessionHand, parseSessionProvider('openai-codex', 'terra-xl'));
    setSessionProvider(sessionOp, parseSessionProvider('openai-codex', 'terra-xl'));
    const spawned: (readonly string[])[] = [];
    try {
      const handRes = await runTuiSelfRestartOnStaleBuild({
        scriptPath: '/opt/elanous.mjs',
        args: ['--provider', 'openai-codex', '--model', 'terra-xl'],
        migrateSessionId: sessionHand,
        seat: 'HAND-07',
        supplyPlanProvider: () => ({ provider: 'openrouter', model: 'or-glm' }),
        stale: () => ({ stale: false, reason: 'current' }),
        owned: () => ({ sessionId: sessionHand, at: Date.now() }),
        liveActiveSessionId: () => sessionHand,
        sessionExists: () => true,
        globalLatestSessionId: () => null,
        retireCurrentTui: () => {},
        spawnChild: async (_cmd, argv) => {
          spawned.push(argv);
          return 0;
        },
        log: () => {},
      });
      expect(handRes.outcome).toBe('relaunch');
      // HAND-BRAIN-KEEP-SUB (a · 대표 12-03): a hand already on a codex subscription brain keeps it — the supply plan never
      // overwrites a usable subscription brain with paid OpenRouter.
      expect(spawned[0]).toEqual(['/opt/elanous.mjs', '--provider', 'openai-codex', '--model', 'terra-xl', '--resume', sessionHand]);

      const opRes = await runTuiSelfRestartOnStaleBuild({
        scriptPath: '/opt/elanous.mjs',
        args: ['--provider', 'auto'],
        migrateSessionId: sessionOp,
        seat: 'OP',
        supplyPlanProvider: () => ({ provider: 'openrouter', model: 'or-glm' }),
        stale: () => ({ stale: false, reason: 'current' }),
        owned: () => ({ sessionId: sessionOp, at: Date.now() }),
        liveActiveSessionId: () => sessionOp,
        sessionExists: () => true,
        globalLatestSessionId: () => null,
        retireCurrentTui: () => {},
        spawnChild: async (_cmd, argv) => {
          spawned.push(argv);
          return 0;
        },
        log: () => {},
      });
      expect(opRes.outcome).toBe('relaunch');
      expect(spawned[1]).toEqual(['/opt/elanous.mjs', '--provider', 'openai-codex', '--model', 'terra-xl', '--resume', sessionOp]);
    } finally {
      clearSessionProvider(sessionHand);
      clearSessionProvider(sessionOp);
    }
  });
});
