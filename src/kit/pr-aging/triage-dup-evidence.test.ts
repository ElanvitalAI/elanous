// TRIAGE-DUP-EVIDENCE (대표 12-03 «오판 이유 확인하고 근본 개선»): replays the 12-03 03:22–04:56 misjudgement — distinct ACP parity
// PRs, each declaring its own `cell: ACP-PARITY-<X>`, were resolved by the board to the umbrella cell ACP-PARITY (its evidence
// cites every child PR) and closed as «superseded (same cell ACP-PARITY)». Expectations are independent literals.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  applyTriage, applyTriageWithSmartMerge, countDuplicateWorkPairs, livePrTriagePolicy, parsePrTriagePolicy, prAgingPolicyPath, prWorkFingerprint, triageRows,
  type TriageEffects, type TriagePr, type TriageJob,
} from './index.js';

const NOW = Date.parse('2026-12-03T04:56:00Z');
const head = (n: number) => `${n}`.padEnd(40, 'c');
const UMBRELLA = { id: 'ACP-PARITY', status: 'green' } as const;

const mk = (o: Partial<TriagePr> & { pr: number }): TriagePr => ({
  head: head(o.pr), base: 'main', draft: true, title: `pr ${o.pr}`, labels: [],
  headAt: { at: NOW - 30 * 60_000, source: 'pr-updated' }, held: false, green: null, olderReceipt: false,
  redSteps: [], landRefusals: [], cell: UMBRELLA, ...o,
});

// The real shapes of 12-03 (title · first body line · branch · files) — disjoint changes under one umbrella cell.
const acpPrs = (): TriagePr[] => [
  mk({ pr: 42178, title: 'docs(conductor): ACP brain vs native parity matrix + ACP v2 status (ACP-PARITY-MATRIX)', body: 'cell: ACP-PARITY-MATRIX\n', headRef: 'claude-op/acp-parity-doc',
    files: ['docs/conductor/ACP-PARITY.md', 'docs/conductor/CONDUCTOR.md', 'docs/conductor/cells/ACP-PARITY.md'] }),
  mk({ pr: 42187, title: 'feat(llm): ACP model refs work wherever a model is chosen (ACP-PARITY-MODEL-REFS)', body: 'cell: ACP-PARITY-MODEL-REFS\n', headRef: 'claude-op/acp-parity-model-refs',
    files: ['src/acp/client.ts', 'src/llm.ts', 'src/user-config.ts', 'test/acp-parity-model-refs.test.ts'] }),
  mk({ pr: 42189, title: 'feat(usage): ACP turns metered as subscription (ACP-PARITY-METERING)', body: 'cell: ACP-PARITY-METERING\n', headRef: 'claude-op/acp-parity-metering',
    files: ['src/budget/types.ts', 'src/budget/unified-usage.ts', 'test/acp-parity-metering.test.ts'] }),
  mk({ pr: 42190, title: 'feat(tui): subscription models in /model, /provider (ACP-PARITY-TUI)', body: 'cell: ACP-PARITY-TUI\n', headRef: 'claude-op/acp-parity-tui',
    files: ['src/models/context-window.ts', 'src/tui/slash/model.ts', 'test/acp-parity-tui.test.ts'] }),
  mk({ pr: 42192, title: 'feat(onboarding): signed-in subscription becomes the brain (ACP-PARITY-ONBOARDING)', body: 'cell: ACP-PARITY-ONBOARDING\n', headRef: 'claude-op/acp-parity-onboarding',
    files: ['src/cli/llm-detect-cli.ts', 'src/tui/chat/error-card.ts', 'test/acp-parity-onboarding.test.ts'] }),
  mk({ pr: 42193, title: 'feat(llm): reasoning effort reaches a claude ACP brain (ACP-PARITY-EFFORT)', body: 'cell: ACP-PARITY-EFFORT\n', headRef: 'claude-op/acp-parity-effort',
    files: ['src/acp/client.ts', 'src/llm/acp-llm/pool.ts', 'test/acp-parity-effort.test.ts'] }),
  mk({ pr: 42203, title: 'feat(guardian): ACP subscription windows feed the fuel ledger (ACP-PARITY-FUEL-LEDGER)', headRef: 'claude-op/acp-parity-fuel-ledger',
    body: '## SCQA\n\nCloses ACP-PARITY matrix rows **35 · 36**. The matrix doc is left as is.\n',
    files: ['src/guardian-agent/fuel-phase.ts', 'src/model-tier/subscription-advisor-ledger.ts', 'test/acp-parity-fuel-ledger.test.ts'] }),
];

const recorder = () => {
  const closed: number[] = []; const comments: Array<{ pr: number; body: string }> = [];
  const events: string[] = [];
  const fx: TriageEffects = {
    ready: () => ({ ok: true }),
    close: pr => { closed.push(pr); events.push(`close #${pr}`); return { ok: true }; },
    notifySuperseded: row => { events.push(`notice #${row.pr} -> #${row.dupOf}`); return { ok: true }; },
    comment: (pr, body) => { comments.push({ pr, body }); return { ok: true }; },
    launchPregate: () => ({ ok: true }),
    alive: () => false,
    incidents: () => ({ opened: [], open: 0 }),
  };
  return { fx, closed, comments, events };
};

describe('TRIAGE-DUP-EVIDENCE · same umbrella cell is not duplicate work', () => {
  const pol = livePrTriagePolicy()!;

  test('the PR\'s declared id wins over the board-resolved umbrella cell (and a refinement wins over its prefix)', () => {
    const [matrix, , , , , , fuel] = acpPrs();
    expect(prWorkFingerprint(matrix!)).toEqual({ kind: 'cell', id: 'ACP-PARITY-MATRIX', key: 'cell:ACP-PARITY-MATRIX' });
    expect(prWorkFingerprint(fuel!)).toEqual({ kind: 'cell', id: 'ACP-PARITY-FUEL-LEDGER', key: 'cell:ACP-PARITY-FUEL-LEDGER' });
    expect(prWorkFingerprint({ title: 'chore: x', cell: UMBRELLA })).toEqual({ kind: 'cell', id: 'ACP-PARITY', key: 'cell:ACP-PARITY' });
  });

  test('12-03 replay: seven distinct ACP parity PRs under ACP-PARITY → none closed, no duplicate pair', () => {
    const prs = acpPrs();
    expect(countDuplicateWorkPairs(prs, { keepLabels: ['elanous:keep'], minFileOverlap: 0.8 }).pairs).toBe(0);
    const rows = triageRows(prs, pol, NOW);
    expect(rows.filter(r => r.cls === 'close' || r.cls === 'dup-candidate')).toEqual([]);
    const { fx, closed, comments } = recorder();
    applyTriage(rows, pol, fx, {}, new Date(NOW));
    expect(closed).toEqual([]);
    expect(comments).toEqual([]);
  });

  test('even with no declared ids, one resolved umbrella cell with disjoint files is a stack — none closed', () => {
    const prs = acpPrs().map(p => ({ ...p, title: `feat: change ${p.pr}`, body: '' }));
    expect(countDuplicateWorkPairs(prs, { minFileOverlap: 0.8 }).pairs).toBe(0);
    expect(triageRows(prs, pol, NOW).filter(r => r.cls === 'close')).toEqual([]);
  });

  test('two PRs with the same id and ≥ 80% file overlap → the older draft is closed, the newer stays', () => {
    const files = ['src/acp/client.ts', 'src/llm/acp-llm/pool.ts', 'src/llm/acp-llm/provider.ts', 'src/llm/acp-llm/backends.ts', 'test/acp-parity-effort.test.ts'];
    const prs = [
      mk({ pr: 42193, title: 'feat(llm): effort (ACP-PARITY-EFFORT)', body: 'cell: ACP-PARITY-EFFORT\n', headRef: 'claude-op/acp-parity-effort', files }),
      mk({ pr: 42210, title: 'feat(llm): effort, again (ACP-PARITY-EFFORT)', body: 'cell: ACP-PARITY-EFFORT\n', headRef: 'hand-7/acp-parity-effort', files: [...files.slice(0, 4), 'test/acp-parity-effort-2.test.ts', 'test/acp-parity-effort.test.ts'] }),
    ];
    const rows = triageRows(prs, pol, NOW);
    expect(rows.find(r => r.pr === 42193)).toEqual({ pr: 42193, head: head(42193), cls: 'close', dupOf: 42210, why: 'superseded by #42210 (same cell ACP-PARITY-EFFORT · changed files overlap #42210 0.83 ≥ 0.8)' });
    expect(rows.find(r => r.pr === 42210)?.cls).toBe('pregate');
    const { fx, closed } = recorder();
    applyTriage(rows, pol, fx, {}, new Date(NOW));
    expect(closed).toEqual([42193]);
  });

  test('a shared branch or goal does not supply supersession evidence', () => {
    const newPr = mk({ pr: 42222, title: 'New (SIM-CELL-MODE)', headRef: 'synthetic/shared', files: ['src/mode.ts'] });
    const oldPr = mk({ pr: 42221, title: 'Old (SIM-CELL-MODE)', headRef: 'synthetic/shared', files: ['docs/mode.md'] });
    expect(triageRows([oldPr, newPr], pol, NOW).map(r => r.cls)).toEqual(['pregate', 'pregate']);
    const goalPrs = [oldPr, newPr].map(p => ({ ...p, title: 'Mode', cell: null, body: 'Goal: implement-mode', files: ['src/mode.ts'] }));
    expect(triageRows(goalPrs, pol, NOW).map(r => r.cls)).toEqual(['pregate', 'pregate']);
  });

  for (const apply of [applyTriage, applyTriageWithSmartMerge]) {
    test(`${apply.name} delivers the supersession notice before close and blocks on delivery failure`, async () => {
      const rows = triageRows([
        mk({ pr: 42231, title: 'Old (SIM-CELL-MODE)', files: ['src/mode.ts'] }),
        mk({ pr: 42232, title: 'New (SIM-CELL-MODE)', files: ['src/mode.ts'] }),
      ], pol, NOW);
      const { fx, events } = recorder();
      const failed = await apply(rows, pol, { ...fx, notifySuperseded: () => ({ ok: false }) }, {}, new Date(NOW));
      expect(failed.acts[0]?.state).toBe('failed');
      expect(events).toEqual([]);
      const closeFailed = await apply(rows, pol, { ...fx, close: () => ({ ok: false }) }, failed.jobs, new Date(NOW));
      expect(closeFailed.acts[0]?.state).toBe('failed');
      const succeeded = await apply(rows, pol, fx, closeFailed.jobs, new Date(NOW));
      expect(succeeded.acts[0]?.state).toBe('closed');
      expect(events).toEqual(['notice #42231 -> #42232', 'close #42231']);
    });
  }

  test('below the overlap threshold the same id is still a stack', () => {
    const prs = [
      mk({ pr: 42300, title: 'a (ACP-PARITY-TUI)', files: ['src/a.ts', 'src/b.ts', 'src/c.ts'] }),
      mk({ pr: 42301, title: 'b (ACP-PARITY-TUI)', files: ['src/a.ts', 'src/d.ts', 'src/e.ts'] }),
    ];
    expect(triageRows(prs, pol, NOW).map(r => r.cls)).toEqual(['pregate', 'pregate']);
  });

  test('the newer PR saying «supersedes #N» is duplicate evidence', () => {
    const prs = [
      mk({ pr: 42400, title: 'a (ACP-PARITY-TUI)', files: ['src/a.ts'] }),
      mk({ pr: 42401, title: 'b (ACP-PARITY-TUI)', body: 'Supersedes #42400 — rebuilt on main.\n', files: ['src/z.ts'] }),
    ];
    expect(triageRows(prs, pol, NOW)[0]).toMatchObject({ pr: 42400, cls: 'close', why: 'superseded by #42401 (same cell ACP-PARITY-TUI · #42401 says supersedes #42400)' });
    const [older, newer] = prs;
    expect(triageRows([older!, { ...newer!, title: 'b (ACP-PARITY-EFFORT)' }], pol, NOW)[0]?.cls).toBe('pregate');
    expect(triageRows([older!, { ...newer!, body: 'The question is whether this supersedes #42400.' }], pol, NOW)[0]?.cls).toBe('pregate');
  });

  test('a duplicate with a same-head GREEN receipt (or not draft) is never closed — one «keep or close?» comment per head', () => {
    const files = ['src/x.ts', 'src/y.ts'];
    const prs = [
      mk({ pr: 42500, title: 'a (ACP-PARITY-DOCTOR)', files, green: 'LIGHT_PASS_NOT_FULL_GATE' }),
      mk({ pr: 42501, title: 'b (ACP-PARITY-DOCTOR)', files, draft: false }),
      mk({ pr: 42502, title: 'c (ACP-PARITY-DOCTOR)', files }),
    ];
    const rows = triageRows(prs, pol, NOW);
    expect(rows.map(r => [r.pr, r.cls, r.dupOf])).toEqual([[42500, 'dup-candidate', 42502], [42501, 'dup-candidate', 42502], [42502, 'pregate', undefined]]);
    expect(rows[0]!.why).toBe('possible duplicate of #42502 (same cell ACP-PARITY-DOCTOR · changed files overlap #42502 1.00 ≥ 0.8) · same-head GREEN LIGHT_PASS_NOT_FULL_GATE — never auto-closed');
    const first = recorder();
    const r1 = applyTriage(rows, pol, first.fx, {}, new Date(NOW));
    expect(first.closed).toEqual([]);
    expect(first.comments.map(c => c.pr)).toEqual([42500, 42501]);
    expect(first.comments[0]!.body).toStartWith('[train-manager · PR triage] possible duplicate of #42502 — keep or close?');
    expect(r1.acts.filter(a => a.cls === 'dup-candidate').map(a => a.state)).toEqual(['commented', 'commented']);
    // the next run on the same heads does not comment again
    const second = recorder();
    const r2 = applyTriage(rows, pol, second.fx, r1.jobs as Record<string, TriageJob>, new Date(NOW + 30 * 60_000));
    expect(second.comments).toEqual([]);
    expect(r2.acts.filter(a => a.cls === 'dup-candidate').map(a => a.state)).toEqual(['commented-before', 'commented-before']);
  });

  test('policy: triage.duplicate.min_file_overlap is read from the YAML and refused outside 0..1', () => {
    expect(pol.duplicate).toEqual({ minFileOverlap: 0.8 });
    const text = readFileSync(prAgingPolicyPath(), 'utf8');
    expect(() => parsePrTriagePolicy(text.replace('min_file_overlap: 0.8', 'min_file_overlap: 1.5'))).toThrow('triage.duplicate.min_file_overlap');
    expect(() => parsePrTriagePolicy(text.replace('min_file_overlap: 0.8', 'min_file_overlap: many'))).toThrow('triage.duplicate.min_file_overlap');
  });
});
