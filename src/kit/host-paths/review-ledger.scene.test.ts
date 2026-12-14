// HOST-PATH-LITERALS-TO-CFG scene (12-13 DR incident): the review stage ledger written at the office HQ (macOS · trainRepo =
// the office literal) is read by the review loop on the Linux DR HQ. Before: the loop resolved the office path, found nothing and
// every round «failed without a reason». After: the fold yields a token, this host resolves it, and new asks store tokens.
import { describe, expect, test } from 'bun:test';
import { loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, requestReview, type ReviewIo } from '../stage-ledger/review.js';
import { hostPathRoots, parseHostPathsConfig, portableHostPath, resolvePortablePath } from './index.js';

const MAC = ['', 'Users', 'joosung'].join('/');
const LINUX = ['', 'home', 'x'].join('/');
const H = 'cccccccccccccccccccccccccccccccccccccccc';
const at = new Date('2026-12-13T10:00:00.000Z');

function io(): ReviewIo & { store: ReturnType<typeof memoryReviewLedgerStore> } {
  return { store: memoryReviewLedgerStore(), policy: loadReviewStagePolicy().policy! };
}

describe('scene: office ledger → Linux DR review loop', () => {
  test('a legacy row (office literal) folds to a token and resolves on the Linux host', () => {
    const r = io();
    requestReview(r, { pr: 46001, head: H, actor: 'LAND-TRAIN', via: 'land-train', trainRepo: '${hq.root}/latest' }, at);
    // The row as the office HQ wrote it before this change — the same row, with the host literal.
    (r.store.rows[0]!.meta as Record<string, unknown>).trainRepo = `${MAC}/elanous-hq/latest`;
    const entry = projectReviewLedger(r.store.rows).entries.get(`pr:46001@${H}`) ?? [...projectReviewLedger(r.store.rows).entries.values()][0]!;
    expect(entry.trainRepo).toBe('${hq.root}/latest');
    const linux = hostPathRoots({ home: LINUX, configDir: `${LINUX}/.elanous-hqstate` });
    expect(resolvePortablePath(entry.trainRepo!, linux)).toBe(`${LINUX}/elanous-hq/latest`);
  });

  test('a new ask with an absolute checkout stores the token, and the same checkout from another host dedupes', () => {
    const r = io();
    const first = requestReview(r, { pr: 46002, head: H, actor: 'LAND-TRAIN', via: 'land-train', trainRepo: `${MAC}/elanous-hq/latest` }, at);
    expect(first.ok).toBe(true);
    expect((r.store.rows[0]!.meta as Record<string, unknown>).trainRepo).toBe('${hq.root}/latest');
    const again = requestReview(r, { pr: 46002, head: H, actor: 'LAND-TRAIN', via: 'land-train', trainRepo: `${LINUX}/elanous-hq/latest` }, at);
    expect(again.ok && again.deduped).toBe(true);
    expect(r.store.rows.length).toBe(1);
  });

  test('custom HQ roots: writer (paths.hqRoot=/opt/hqa) → ledger → reader (paths.hqRoot=/srv/hq) on another user', () => {
    const writer = hostPathRoots({ home: `${MAC}`, configDir: `${MAC}/.elanous`, config: parseHostPathsConfig({ hqRoot: '/opt/hqa' }) });
    const reader = hostPathRoots({ home: `${LINUX}`, configDir: `${LINUX}/.elanous`, config: parseHostPathsConfig({ hqRoot: '/srv/hq' }) });
    const r = io();
    // The live writer (land-graph/train/live.ts) tokenizes with its own roots before the ledger door.
    requestReview(r, { pr: 46003, head: H, actor: 'LAND-TRAIN', via: 'land-train', trainRepo: portableHostPath('/opt/hqa/latest', writer) }, at);
    const entry = [...projectReviewLedger(r.store.rows).entries.values()][0]!;
    expect(entry.trainRepo).toBe('${hq.root}/latest');
    expect(resolvePortablePath(entry.trainRepo!, reader)).toBe('/srv/hq/latest');
  });

  test('a non-layout absolute checkout is never guessed into a home token by the ledger door', () => {
    const r = io();
    requestReview(r, { pr: 46004, head: H, actor: 'LAND-TRAIN', via: 'land-train', trainRepo: `${MAC}/custom-hq/latest` }, at);
    expect((r.store.rows[0]!.meta as Record<string, unknown>).trainRepo).toBe(`${MAC}/custom-hq/latest`);
  });
});
