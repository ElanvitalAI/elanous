// COORDINATOR-GENERALIZE: repo-scoped coordinator profile + 4 ledgers (demands · directives · retro · queue)
// with zero HQ path coupling, and HQ modeled as a coordinator of coordinators on the exact same engine.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFederationCoordinator,
  createProjectCoordinator,
  findHqPathLeaks,
} from './project-coordinator.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRepo(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `coord-gen-${label}-`));
  dirs.push(dir);
  return dir;
}

describe('COORDINATOR-GENERALIZE: project-repo coordinator profile & 4 ledgers + coordinator-of-coordinators', () => {
  test('anchors profile and all 4 ledgers to project repo root with zero HQ path leakage', () => {
    const repo = tempRepo('todo');
    let clock = new Date('2026-12-02T05:00:00.000Z');
    const coord = createProjectCoordinator({
      repoRoot: repo,
      coordinatorId: 'TODO-COORD',
      projectName: 'Todo App',
      handSeats: ['TODO-HAND-1', 'TODO-HAND-2'],
      now: () => clock,
    });

    expect(findHqPathLeaks(coord.paths)).toEqual([]);
    const saved = coord.saveProfile();
    expect(saved.scope).toBe('project');
    expect(saved.handSeats).toEqual(['TODO-HAND-1', 'TODO-HAND-2']);

    // 1. Demands ledger
    const dem = coord.recordDemand({ title: 'Add dark mode toggle', source: 'webchat', priority: 'P1' });
    expect(coord.listDemands()).toHaveLength(1);

    // 2. Directives ledger (latest-wins supersede + expiry)
    const d1 = coord.recordDirective({ id: 'd-1', text: 'Ship v1 today', issuer: 'owner' });
    coord.recordDirective({ id: 'd-2', text: 'Ship v1 with dark mode', issuer: 'owner', supersedes: d1.id });
    coord.recordDirective({ id: 'd-exp', text: 'Expired rule', issuer: 'owner', expiresAt: '2026-12-02T04:00:00.000Z' });
    expect(coord.activeDirectives().map((d) => d.id)).toEqual(['d-2']);

    // 3. Retro ledger
    coord.recordRetro({ summary: 'Sprint 1 landed cleanly', lessons: ['Keep tests deterministic'], actionItems: ['Add visual smoke test'] });
    expect(coord.listRetros()).toHaveLength(1);

    // 4. Queue ledger
    const item = coord.enqueueWork({ title: 'Implement dark theme tokens', demandId: dem.id, assignedTo: 'TODO-HAND-1' });
    coord.updateWorkStatus(item.id, 'running');
    expect(coord.listQueue()[0]!.status).toBe('running');

    expect(coord.snapshot()).toMatchObject({
      openDemands: 1,
      activeDirectives: 1,
      queuePending: 0,
      queueRunning: 1,
      retroCount: 1,
    });
  });

  test('models HQ as a coordinator of coordinators using the exact same engine', () => {
    const repoA = tempRepo('alpha');
    const repoB = tempRepo('beta');
    const fedRepo = tempRepo('fed');
    const fixed = new Date('2026-12-02T05:30:00.000Z');

    const coordA = createProjectCoordinator({ repoRoot: repoA, coordinatorId: 'ALPHA-COORD', projectName: 'Alpha', now: () => fixed });
    const coordB = createProjectCoordinator({ repoRoot: repoB, coordinatorId: 'BETA-COORD', projectName: 'Beta', now: () => fixed });

    coordA.recordDemand({ title: 'Ship auth', source: 'user', priority: 'P0' });
    coordA.enqueueWork({ title: 'Auth PR', assignedTo: 'ALPHA-HAND-1', status: 'running' });
    coordB.recordDemand({ title: 'Ship billing', source: 'user', priority: 'P1' });
    coordB.enqueueWork({ title: 'Billing PR', assignedTo: 'BETA-HAND-1', status: 'queued' });

    const fed = createFederationCoordinator({
      repoRoot: fedRepo,
      coordinatorId: 'META-COORD',
      children: [coordA, coordB],
      now: () => fixed,
    });
    fed.engine.saveProfile();

    const sent = fed.dispatchDirective('ALPHA-COORD', { text: 'Prioritize auth security review' });
    expect(sent.issuer).toBe('META-COORD');
    expect(coordA.activeDirectives().map((d) => d.text)).toContain('Prioritize auth security review');
    expect(coordB.activeDirectives()).toEqual([]);

    const summary = fed.rollup();
    expect(summary.federation.profile.scope).toBe('federation');
    expect(summary.federation.profile.childCoordinators).toEqual(['ALPHA-COORD', 'BETA-COORD']);
    expect(summary.projects).toHaveLength(2);
    expect(summary.totals).toEqual({
      openDemands: 2,
      activeDirectives: 1,
      queuePending: 1,
      queueRunning: 1,
    });
  });

  test('detects HQ path leaks if a caller attempts to anchor under elanous-hq or seat-state', () => {
    const leaks = findHqPathLeaks({
      root: '/tmp/elanous-hq/seat-state/OP',
      profile: '/tmp/elanous-hq/seat-state/OP/profile.json',
      demands: '/tmp/ok/demands.jsonl',
      directives: '/tmp/ok/directives.jsonl',
      retro: '/tmp/ok/retro.jsonl',
      queue: '/tmp/ok/queue.jsonl',
    });
    expect(leaks).toHaveLength(2);
  });
});
