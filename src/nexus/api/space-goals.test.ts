// MARKET-CORE-GOAL-TAB (0.4.9 P1):
// Tests for GoalTabStore SQLite persistence and authenticated `/v1/space/goals` Nexus HTTP routes.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GoalTabStore } from '../../market/goal-tab-store.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { NexusEventBus } from './event-bus.js';
import { startNexusHttpServer } from './http-server.js';
import { handleSpaceGoals, SPACE_GOALS_PATH } from './space-goals.js';

const roots: string[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('MARKET-CORE-GOAL-TAB Nexus API & persistence', () => {
  test('persists runs across reopen and isolates personal vs org spaces fail-closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'space-goals-store-'));
    roots.push(dir);
    const dbPath = join(dir, 'space-goals.db');

    const store1 = new GoalTabStore(dbPath);
    const created = await handleSpaceGoals(
      new Request(`http://nexus.invalid${SPACE_GOALS_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spaceId: 'org_k', goalLine: 'Restart staging cache cluster', deliverable: 'ops-action' }),
      }),
      store1,
    );
    expect(created.status).toBe(201);
    const createdJson = await created.json() as { run: { runId: string; status: string }; view: { pendingApprovalCount: number } };
    expect(createdJson.run.status).toBe('awaiting-approval');
    expect(createdJson.view.pendingApprovalCount).toBe(1);
    store1.close();

    // Reopen SQLite database -> run survives restart and remains scoped to org_k only.
    const store2 = new GoalTabStore(dbPath);
    try {
      const personalList = await (await handleSpaceGoals(
        new Request(`http://nexus.invalid${SPACE_GOALS_PATH}?spaceId=personal`),
        store2,
      )).json() as { view: { runs: unknown[] } };
      expect(personalList.view.runs).toEqual([]);

      // Wrong space cannot approve org_k's run.
      const crossSpace = await handleSpaceGoals(
        new Request(`http://nexus.invalid${SPACE_GOALS_PATH}/${createdJson.run.runId}/approval`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spaceId: 'personal', decision: 'approved', by: 'attacker' }),
        }),
        store2,
      );
      expect(crossSpace.status).toBe(404);

      // Same space approves cleanly -> status becomes completed with externalEffectsExecuted = 1.
      const approved = await handleSpaceGoals(
        new Request(`http://nexus.invalid${SPACE_GOALS_PATH}/${createdJson.run.runId}/approval`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spaceId: 'org_k', decision: 'approved', by: 'lead-k' }),
        }),
        store2,
      );
      expect(approved.status).toBe(200);
      const approvedJson = await approved.json() as {
        run: { status: string; externalEffectsExecuted: number; approvalCard: { decision: string; decidedBy?: string } };
        view: { completedCount: number; pendingApprovalCount: number };
      };
      expect(approvedJson.run.status).toBe('completed');
      expect(approvedJson.run.externalEffectsExecuted).toBe(1);
      expect(approvedJson.run.approvalCard).toMatchObject({ decision: 'approved', decidedBy: 'lead-k' });
      expect(approvedJson.view.completedCount).toBe(1);
      expect(approvedJson.view.pendingApprovalCount).toBe(0);

      // Re-deciding a completed run returns 409 conflict.
      const duplicate = await handleSpaceGoals(
        new Request(`http://nexus.invalid${SPACE_GOALS_PATH}/${createdJson.run.runId}/approval`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spaceId: 'org_k', decision: 'rejected' }),
        }),
        store2,
      );
      expect(duplicate.status).toBe(409);
    } finally {
      store2.close();
    }
  });

  test('Nexus HTTP server routes /v1/space/goals behind bearer auth and supports pilot + validation errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-space-goals-'));
    roots.push(dir);
    const spaceGoals = new GoalTabStore(join(dir, 'space-goals.db'));
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const server = startNexusHttpServer({
      state,
      registry: new TabRegistry(state),
      eventBus: new NexusEventBus(),
      spaceGoals,
      metaApi: { bearerToken: 'goal-token', noAuth: false },
      startPort: 45000 + Math.floor(Math.random() * 2000),
    });
    const headers = {
      authorization: 'Bearer goal-token',
      'content-type': 'application/json',
      'sec-fetch-site': 'cross-site',
    };
    try {
      // Unauthenticated requests fail closed (401).
      expect((await fetch(`${server.url}${SPACE_GOALS_PATH}`)).status).toBe(401);

      // Empty goal or invalid deliverable returns 400.
      const emptyRes = await fetch(`${server.url}${SPACE_GOALS_PATH}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ goalLine: '   ' }),
      });
      expect(emptyRes.status).toBe(400);
      const invalidRes = await fetch(`${server.url}${SPACE_GOALS_PATH}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ goalLine: 'Ship dashboard', deliverable: 'unknown-kind' }),
      });
      expect(invalidRes.status).toBe(400);

      // Pilot run completes immediately with 0 external effects.
      const pilotRes = await fetch(`${server.url}${SPACE_GOALS_PATH}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ spaceId: 'personal', goalLine: 'Scale workers (pilot)', deliverable: 'ops-action', pilot: true }),
      });
      expect(pilotRes.status).toBe(201);
      const pilotJson = await pilotRes.json() as {
        run: {
          status: string;
          externalEffectsExecuted: number;
          evidenceCard: { cardId: string; deliverable: string; title: string; summary: string; artifacts: string[]; pilot: boolean; verified: boolean };
        };
      };
      expect(pilotJson.run.status).toBe('completed');
      expect(pilotJson.run.externalEffectsExecuted).toBe(0);
      expect(pilotJson.run.evidenceCard.cardId.length).toBeGreaterThan(0);
      expect(pilotJson.run.evidenceCard.deliverable).toBe('ops-action');
      expect(pilotJson.run.evidenceCard.artifacts.length).toBeGreaterThan(0);
      expect(pilotJson.run.evidenceCard.verified).toBe(true);
      expect(pilotJson.run.evidenceCard.pilot).toBe(true);

      // GET retrieves persisted run.
      const getRes = await fetch(`${server.url}${SPACE_GOALS_PATH}?spaceId=personal`, { headers });
      expect(getRes.status).toBe(200);
      const getJson = await getRes.json() as { view: { completedCount: number; runs: unknown[] } };
      expect(getJson.view.completedCount).toBe(1);
      expect(getJson.view.runs.length).toBe(1);

      // Identical goals and Korean goals in different spaces do not collide on PRIMARY KEY.
      const k1 = await fetch(`${server.url}${SPACE_GOALS_PATH}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ spaceId: 'personal', goalLine: '배포 상태 점검' }),
      });
      expect(k1.status).toBe(201);
      const k2 = await fetch(`${server.url}${SPACE_GOALS_PATH}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ spaceId: 'org_k', goalLine: '배포 상태 점검' }),
      });
      expect(k2.status).toBe(201);
      const k1Json = await k1.json() as { run: { runId: string } };
      const k2Json = await k2.json() as { run: { runId: string } };
      expect(k1Json.run.runId).not.toBe(k2Json.run.runId);
    } finally {
      server.stop();
      spaceGoals.close();
    }
  });
});
