import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../src/ux-sim/simkit/run.js';
import { simWorldScenarios } from '../src/ux-sim/sim-world/judge/review-waiver-no-crown-card.js';
import { createSimWorldRecorder } from '../src/ux-sim/sim-world/recorder.js';

const parent = mkdtempSync(join(tmpdir(), 'rw-no-crown-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

describe('REVIEW-WAIVER-NO-CROWN-CARD', () => {
  test('SimKit pack judge/REVIEW-WAIVER-NO-CROWN-CARD passes green with zero failures', async () => {
    const res = await runSimKit({
      ref: 'judge/REVIEW-WAIVER-NO-CROWN-CARD',
      cell: 'REVIEW-WAIVER-NO-CROWN-CARD',
      seeds: [1],
      engine: 'graph',
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(res.graphStatus).toBe('done');
    expect(res.receipt.verdict).toBe('green');
    expect(res.receipt.scenes).toEqual(['REVIEW-WAIVER-NO-CROWN-CARD']);
    expect(res.receipt.totals).toMatchObject({ runs: 1, pass: 1, xfail: 0, failures: 0 });
  });

  test('observed card counts, decisions raises, repair queue rows, and fail-closed waiting states match every done-when scenario', async () => {
    const universeRoot = mkdtempSync(join(parent, 'universe-'));
    const recDir = join(parent, 'rec');
    const recorder = createSimWorldRecorder({
      dir: recDir,
      world: 'judge',
      scenario: 'REVIEW-WAIVER-NO-CROWN-CARD',
      engine: 'graph',
      seed: 1,
    });
    const verdict = await simWorldScenarios[0]!.run({
      world: 'judge',
      universeRoot,
      seed: 1,
      engine: 'graph',
      scenarioId: 'REVIEW-WAIVER-NO-CROWN-CARD',
      recorder,
      random: () => 0.5,
      device: <T>(id: string): T => { throw new Error(`unexpected device ${id}`); },
    });
    expect(verdict).toEqual({ ok: true });
    const finalized = recorder.finalize({
      world: 'judge',
      scenario: 'REVIEW-WAIVER-NO-CROWN-CARD',
      engine: 'graph',
      seed: 1,
      expected: 'green',
      actual: 'pass',
      verdict: 'pass',
      diffFirstLine: null,
      observedReason: null,
    });
    expect(finalized.ok).toBe(true);
    const events = readFileSync(join(recDir, 'events.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as { kind: string; data: unknown });
    const observed = events.find(e => e.kind === 'review-waiver-no-crown-card:observed')?.data as {
      nonSecurity: { status: string; waived: number; raises: number; cards: number; sent: number; admit: boolean };
      pregateRed: { status: string; raises: number; cards: number; sent: number; repairFirst: number; repairSecond: number; queueRows: number };
      missingReceipt: { status: string; raises: number; cards: number; sent: number; repairFirst: number; repairSecond: number; queueRows: number; nextOwner: string };
      security4: { status: string; waived: number; raises: number; cards: number; sent: number; refs: string[] };
      unreadableDelegation: { status: string; raises: number; cards: number; sent: number; waiting: Array<{ why: string }>; line: string };
      missingAt: { loadOk: boolean; status: string; raises: number; cards: number; sent: number; waiting: Array<{ why: string }>; line: string };
    };
    expect(observed.nonSecurity).toEqual({ status: 'done', waived: 1, raises: 0, cards: 0, sent: 0, admit: true });
    expect(observed.pregateRed).toEqual({ status: 'done', raises: 0, cards: 0, sent: 0, repairFirst: 1, repairSecond: 0, queueRows: 1 });
    expect(observed.missingReceipt).toEqual({ status: 'done', raises: 0, cards: 0, sent: 0, repairFirst: 1, repairSecond: 0, queueRows: 1, nextOwner: 'land-graph' });
    expect(observed.security4).toMatchObject({ status: 'done', waived: 0, raises: 1, cards: 1, sent: 1 });
    expect(observed.security4.refs).toContain('kind:review-waiver');
    expect(observed.security4.refs).toContain('class:security');
    expect(observed.unreadableDelegation.status).toBe('waiting');
    expect(observed.unreadableDelegation.raises).toBe(0);
    expect(observed.unreadableDelegation.cards).toBe(0);
    expect(observed.unreadableDelegation.sent).toBe(0);
    expect(observed.unreadableDelegation.waiting[0]!.why).toContain('fail-closed:');
    expect(observed.missingAt.loadOk).toBe(false);
    expect(observed.missingAt.status).toBe('waiting');
    expect(observed.missingAt.raises).toBe(0);
    expect(observed.missingAt.cards).toBe(0);
    expect(observed.missingAt.sent).toBe(0);
    expect(observed.missingAt.waiting[0]!.why).toContain('fail-closed:');
    expect(observed.missingAt.waiting[0]!.why).toContain('granted_at');
  });
});
