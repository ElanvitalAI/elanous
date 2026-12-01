import { describe, expect, test } from 'bun:test';
import {
  ACTOR_PRESENCE_STATES,
  createNexusActorReadModel,
  hasHeuristicStatusMarker,
  projectElsSidebar,
  projectFedBoard,
  projectPwaSurface,
  projectTelegramStatus,
  verifyFourSurfaceParity,
  type NexusActorReadModelSnapshot,
} from './actor-read-model.js';

describe('SURFACE-ONE-READ-MODEL', () => {
  test('enforces explicit presence states and propagates 1 state change identically across all 4 surfaces with 0 heuristic markers', () => {
    let clock = Date.parse('2026-12-01T14:00:00.000Z');
    const model = createNexusActorReadModel({ now: () => new Date(clock) });

    // Reject unknown/heuristic presence values
    expect(() =>
      model.setState('HAND-1', { presence: 'maybe' as unknown as 'idle' }),
    ).toThrow('invalid explicit actor presence');

    // Verify all 5 canonical presence states propagate identically to els-sidebar, fed-board, PWA, TG /status
    for (const presence of ACTOR_PRESENCE_STATES) {
      clock += 1_000;
      model.setState('HAND-1', {
        presence,
        currentCell: presence === 'working' ? 'SURFACE-ONE-READ-MODEL' : null,
        waitingHumanCount: presence === 'waiting-human' ? 2 : 0,
        kpi: { label: 'lands_h', value: 4, unit: '/h' },
        blockedReason: presence === 'blocked' ? 'waiting-pregate' : null,
      });

      const snap = model.snapshot();
      const parity = verifyFourSurfaceParity(snap);
      expect(parity).toEqual({ ok: true, heuristicMarkerCount: 0, mismatches: [] });

      const els = projectElsSidebar(snap)[0]!;
      const board = projectFedBoard(snap)[0]!;
      const pwa = projectPwaSurface(snap).items[0]!;
      const tg = projectTelegramStatus(snap).items[0]!;

      expect([els.presence, board.presence, pwa.presence, tg.presence]).toEqual([
        presence,
        presence,
        presence,
        presence,
      ]);
      expect([els.revision, board.revision, pwa.revision, tg.revision]).toEqual([
        snap.revision,
        snap.revision,
        snap.revision,
        snap.revision,
      ]);
    }
  });

  test('detects forbidden heuristic status markers like «!»', () => {
    expect(hasHeuristicStatusMarker('HAND-1 «!» stale')).toBe(true);
    expect(hasHeuristicStatusMarker('HAND-1 [!]')).toBe(true);
    expect(hasHeuristicStatusMarker('HAND-1 [waiting-human] · wait-human=1')).toBe(false);
  });

  test('serves the single Nexus read model over HTTP 200 to all 4 surface consumers', async () => {
    const model = createNexusActorReadModel({ now: () => new Date('2026-12-01T15:00:00.000Z') });
    model.setState('HAND-AGY-1', {
      presence: 'working',
      currentCell: 'SURFACE-ONE-READ-MODEL',
      waitingHumanCount: 0,
      kpi: { label: 'green_rate', value: 100, unit: '%' },
    });

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/api/v1/actors/read-model') {
          return Response.json(model.snapshot(), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/v1/actors/read-model`);
      expect(res.status).toBe(200);
      const snap = (await res.json()) as NexusActorReadModelSnapshot;
      expect(verifyFourSurfaceParity(snap)).toEqual({ ok: true, heuristicMarkerCount: 0, mismatches: [] });
      expect(projectTelegramStatus(snap).text).toContain('/status HAND-AGY-1 working');
    } finally {
      server.stop(true);
    }
  });
});
