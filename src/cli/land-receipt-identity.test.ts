// LAND-SMART-RECEIPT-PATCHID (#42845) — the land side of the receipt identity kit writes `receipt.carried` / `receipt.unmeasured`
// rows into the land ledger (once per pr ⊕ kind ⊕ heads), and pregate GREEN reuse goes through the same identity.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { landReceiptIdentity, liveReviewHoldFor, reuseByIdentity } from './land-graph-cli.js';
import { readLedger, type Receipt } from '../land-graph/land-graph.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function scene() {
  const repo = mkdtempSync(join(tmpdir(), 'land-identity-repo-'));
  const state = mkdtempSync(join(tmpdir(), 'land-identity-state-'));
  roots.push(repo, state);
  const git = gitAt(repo);
  const g = (...a: string[]) => { const r = git(a); if (r.status !== 0) throw new Error(`${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const put = (f: string, body: string, msg: string) => { writeFileSync(join(repo, f), body); g('add', '-A'); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 't'); g('config', 'user.email', 't@t'); g('config', 'commit.gpgsign', 'false');
  put('a.ts', '// a1\n// a2\n// a3\n', 'init');
  g('checkout', '-q', '-b', 'pr'); const h0 = put('a.ts', '// a1\n// a2 PR\n// a3\n', 'pr');
  g('checkout', '-q', 'main'); put('b.ts', 'b\n', 'main moves'); g('update-ref', 'refs/remotes/origin/main', 'main');
  g('checkout', '-q', 'pr'); g('merge', '-q', '--no-edit', 'main'); const h1 = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'main'); put('c.ts', 'c\n', 'main moves again'); g('update-ref', 'refs/remotes/origin/main', 'main');
  g('checkout', '-q', 'pr'); g('merge', '-q', '--no-edit', 'main'); const h2 = g('rev-parse', 'HEAD');
  return { repo, state, h0, h1, h2 };
}

describe('land receipt identity → land ledger', () => {
  test('a carried review is written once as receipt.carried {from_head, to_head, patch_id, kind}', () => {
    const s = scene();
    const id = landReceiptIdentity(s.state, s.repo);
    const m = id.carries(77, 'review-clear', s.h0, s.h1);
    expect(m.same).toBe(true);
    const c = { pr: 77, kind: 'review-clear' as const, from_head: s.h0, to_head: s.h1, patch_id: m.same ? m.patchId : '', via: m.same ? m.via : '' };
    id.carried(c); id.carried(c);
    const rows = readLedger(s.state).filter(r => r.event === 'receipt.carried');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pr: 77, head: s.h1, from_head: s.h0, to_head: s.h1, kind: 'review-clear', mode: 'live' });
    expect(rows[0]!.patch_id).toMatch(/^[0-9a-f]{40}$/);
  });

  test('an unreadable old head → not carried · one receipt.unmeasured row', () => {
    const s = scene();
    const id = landReceiptIdentity(s.state, s.repo);
    const gone = 'f'.repeat(40);
    expect(id.carries(78, 'review-fail', gone, s.h1).same).toBe(false);
    id.carries(78, 'review-fail', gone, s.h1);
    const rows = readLedger(s.state).filter(r => r.event === 'receipt.unmeasured');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pr: 78, from_head: gone, to_head: s.h1, kind: 'review-fail' });
  });

  test('the real admission path: the newest equal-identity FAIL blocks the merged head and is the receipt.carried review-fail row', () => {
    const s = scene();
    const config = mkdtempSync(join(tmpdir(), 'land-identity-config-'));
    roots.push(config);
    mkdirSync(join(config, 'stage-ledger'), { recursive: true });
    const row = (head: string, at: string) => JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', phase: 'result', at,
      meta: { pr: 80, head, reviewed: true, verdict: 'fail', reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', must: ['real defect'] } });
    writeFileSync(join(config, 'stage-ledger', 'review.jsonl'), `${row(s.h0, '2026-12-05T01:00:00Z')}\n${row(s.h1, '2026-12-05T02:00:00Z')}\n`);
    const a = liveReviewHoldFor(s.state, config, s.repo).admission({ number: 80, head: s.h2, title: 'feat: x', files: ['a.ts'] }, null, null);
    expect(a.admit === false && a.cls).toBe('review-fail');
    expect(a.carried).toMatchObject({ kind: 'review-fail', fromHead: s.h1 });
    const rows = readLedger(s.state).filter(r => r.event === 'receipt.carried' && r.pr === 80);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'review-fail', from_head: s.h1, to_head: s.h2, head: s.h2 });
  });

  test('pregate GREEN of the old head is reused for the merged head through the same identity (and logged)', () => {
    const s = scene();
    const id = landReceiptIdentity(s.state, s.repo);
    const green = { head: s.h0, dir: '/x/79-old-aws2' } as unknown as Receipt;
    const r = reuseByIdentity([green], s.h1, old => id.carries(79, 'pregate-green', old, s.h1), id.carried, 79);
    expect(r?.reusedFrom).toBe(s.h0);
    expect(r?.head).toBe(s.h1);
    expect(readLedger(s.state).filter(x => x.event === 'receipt.carried' && x.kind === 'pregate-green')).toHaveLength(1);
  });
});
