// JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-U1 — Deciding one cell after adding a row for its PR to 40 MB stores reads only what changed
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { sealRecord } from '../../../kit/undo-records/seal.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FORTY_MB = 40 * 1024 * 1024;
const SECOND_READ_MAX_BYTES = 64 * 1024;

function fillTo40Mb(file: string, lineFor: (index: number) => string): number {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  let size = 0;
  let i = 0;
  const chunk: string[] = [];
  let chunkBytes = 0;
  while (size < FORTY_MB) {
    const line = lineFor(i++) + '\n';
    chunk.push(line);
    chunkBytes += Buffer.byteLength(line);
    if (chunkBytes >= 1024 * 1024 || size + chunkBytes >= FORTY_MB) {
      appendFileSync(file, chunk.join(''));
      size += chunkBytes;
      chunk.length = 0;
      chunkBytes = 0;
    }
  }
  return statSync(file).size;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-U1',
    title: 'Deciding one cell after adding a row for its PR to 40 MB stores reads only what changed',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'big-stores-'));
      try {
        const pr = 50000 + ctx.seed;
        const head = 'a'.repeat(40);
        const cellId = `BIG-STORE-CELL-${ctx.seed}`;
        const pad = 'p'.repeat(900);
        const nowIso = '2026-12-25T12:00:00.000Z';

        const landFile = join(root, 'land-graph', 'ledger.jsonl');
        const reviewFile = stageLedgerPath(root, 'review');
        const cellLinkFile = join(root, 'land-graph', 'cell-link.jsonl');
        const undoFile = join(root, 'undo-records', 'records.jsonl');
        const holdFile = join(root, 'hold-ledger', 'events.jsonl');
        const decisionsFile = join(root, 'seats', 'OP', 'DECISIONS-OP.tsv');
        const casesFile = join(root, 'loop-agents', 'judge-butler', 'cases.jsonl');

        const storeSizes: Record<string, number> = {
          land: fillTo40Mb(landFile, i => JSON.stringify({ event: 'landed', pr: 1000 + (i % 500), head, pad })),
          review: fillTo40Mb(reviewFile, i => JSON.stringify({ stage: 'review', id: `rev-${i}`, subject: `${1000 + (i % 500)}@${head}`, verdict: 'pass', must: [], securityFindings: [], at: nowIso, pad })),
          cellLink: fillTo40Mb(cellLinkFile, i => JSON.stringify({ pr: 1000 + (i % 500), action: 'attach', cells: [`OTHER-${i % 200}`], basis: 'files', at: nowIso, version: '0.4.28', pad })),
          undo: fillTo40Mb(undoFile, i => JSON.stringify({ cell: `OTHER-${i % 200}`, row: 'C1', scene: 'judge/OTHER', commit: head, without: 'red', with: 'green', at: nowIso, pad })),
          hold: fillTo40Mb(holdFile, i => JSON.stringify({ op: 'add', id: `H-${i}`, owner: 'OP', cells: [`OTHER-${i % 200}`], reason: 'noise', unlock: 'merged:#1', expiresAt: '2026-12-26T00:00:00.000Z', at: nowIso, by: 'OP', pad })),
          decisions: fillTo40Mb(decisionsFile, i => `${nowIso}\tREVIEW-${1000 + (i % 500)}-EDGE\t@${head.slice(0, 12)} ${pad}\tDIRECTOR\tDIRECTOR`),
          cases: fillTo40Mb(casesFile, i => JSON.stringify({ at: nowIso, kind: 'sign', subject: `OTHER-${i % 200}`, why: 'ok', decidedBy: 'JUDGE-BUTLER', supervisedBy: 'JUD', pad })),
        };

        // Seed initial state for the target cell & PR: landed, but review has an open finding so 1st decide does not sign.
        appendFileSync(landFile, JSON.stringify({ event: 'landed', pr, head }) + '\n');
        appendFileSync(reviewFile, JSON.stringify({ stage: 'review', id: 'rev-init', subject: `${pr}@${head}`, verdict: 'fail', must: ['open finding'], securityFindings: [], at: nowIso }) + '\n');
        appendFileSync(cellLinkFile, JSON.stringify({ pr, action: 'attach', cells: [cellId], basis: 'files', at: nowIso, version: '0.4.28' }) + '\n');
        appendFileSync(holdFile, JSON.stringify({ op: 'add', id: 'H-TARGET', owner: 'OP', cells: [cellId], reason: 'awaiting pr row', unlock: `merged:#${pr}`, expiresAt: '2026-12-26T00:00:00.000Z', at: nowIso, by: 'OP' }) + '\n');
        const sealedUndo = JSON.stringify(sealRecord(root, { cell: cellId, row: 'C1', scene: 'judge/X', commit: head, without: 'red', with: 'green', at: nowIso })) + '\n';
        appendFileSync(undoFile, sealedUndo);

        const repoRoot = resolve(import.meta.dir, '../../../..');
        const mod = (rel: string) => JSON.stringify(join(repoRoot, rel));
        const targets = { land: landFile, review: reviewFile, cellLink: cellLinkFile, undo: undoFile, hold: holdFile, decisions: decisionsFile, cases: casesFile };
        const resultPath = join(root, 'measure.json');

        const childScript = `
import fs from 'node:fs';
import { resolve } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const targets = ${JSON.stringify(targets)};
const pathToKey = new Map(Object.entries(targets).map(([k, p]) => [resolve(p), k]));
const openFds = new Map();
let bytes = Object.fromEntries(Object.keys(targets).map(k => [k, 0]));
const resetBytes = () => { bytes = Object.fromEntries(Object.keys(targets).map(k => [k, 0])); };

const { openSync, closeSync, readSync, readFileSync } = fs;
fs.openSync = (p, ...a) => {
  const fd = openSync(p, ...a);
  const k = pathToKey.get(resolve(String(p)));
  if (k) openFds.set(fd, k);
  return fd;
};
fs.closeSync = (fd) => { openFds.delete(fd); return closeSync(fd); };
fs.readSync = (fd, ...a) => {
  const n = readSync(fd, ...a);
  const k = openFds.get(fd);
  if (k && n > 0) bytes[k] += n;
  return n;
};
fs.readFileSync = (p, ...a) => {
  const out = readFileSync(p, ...a);
  const k = pathToKey.get(resolve(String(p)));
  if (k) bytes[k] += Buffer.byteLength(out);
  return out;
};
syncBuiltinESMExports();

const { indexLandLedger } = await import(${mod('src/land-graph/ledger-index.ts')});
const { contractReviewAtLanded } = await import(${mod('src/kit/requirement-judge/contract-review.ts')});
const { edgeRuling, rulingStamp } = await import(${mod('src/kit/requirement-judge/edge-ruling.ts')});
const { readSweepRows, pipelineCellsByPr } = await import(${mod('src/land-graph/main-cell-link.ts')});
const { bindingOf } = await import(${mod('src/land-graph/pr-binding.ts')});
const { readUndoStore } = await import(${mod('src/kit/undo-records/store.ts')});
const { readHolds } = await import(${mod('src/hold-ledger/hold-ledger.ts')});
const { fileMemory } = await import(${mod('src/judge-butler/memory.ts')});
const { signingCache } = await import(${mod('src/kit/pr-facts/sign-cache.ts')});
const { collectPrFacts } = await import(${mod('src/judge-butler/collector.ts')});
const { runTick } = await import(${mod('src/judge-butler/body.ts')});

const root = ${JSON.stringify(root)};
const pr = ${pr};
const head = ${JSON.stringify(head)};
const cellId = ${JSON.stringify(cellId)};
const now = new Date(${JSON.stringify(nowIso)});
const decisionsFile = ${JSON.stringify(decisionsFile)};

const cells = [{
  id: cellId, title: cellId, status: 'yellow', owner: 'TC-H-1',
  evidence: '#' + pr + ' merged', doneCriterion: 'Merged change with passing receipt',
  updatedAt: '2026-12-25T11:00:00.000Z', updatedBy: 'TC',
}];

const decideOnce = async () => {
  const pipeline = pipelineCellsByPr(readSweepRows(root));
  const cache = signingCache(root, prNum => indexLandLedger(targets.land).generation(prNum), () => {}, {
    file: root + '/sign-cache.json',
    scenes: () => new Map(),
    inactiveRefreshTicks: 0,
    ruling: prNum => rulingStamp(prNum, decisionsFile),
  });
  const deps = {
    signingCache: cache,
    cacheDir: root,
    merged: new Map([[pr, head]]),
    landedHead: prNum => indexLandLedger(targets.land).landedHead(prNum),
    prMeta: () => ({ head, files: ['src/a.ts'], title: cellId, body: '칸: ' + cellId, headRef: 'b' }),
    cells,
    pipelineCells: prNum => pipeline.get(prNum) ?? [],
    receipt: (_p, h) => ({ head: h, dir: 'PREGATE-GREEN/' + pr + '-' + h.slice(0, 12) + '-sim', focusedFiles: 1, focused: { pass: 2, fail: 0 }, focusedExit: 0, focusedList: ['src/a.ts'] }),
    security: () => [],
    contractReview: (prNum, h) => contractReviewAtLanded(root, prNum, h, {
      ruling: (rp, rh) => edgeRuling(rp, rh, decisionsFile),
    }),
  };
  const prFacts = collectPrFacts([pr], deps);
  const undo = readUndoStore(root);
  const holds = readHolds(root, now);
  const mem = fileMemory(root);
  mem.cases(10);
  const signed = [];
  let cellStatus = 'yellow';
  const report = await runTick(
    { now, version: '0.4.28', cells, prFacts, holds, blocks: [], hands: [] },
    {
      memory: mem,
      merged: new Set([pr]),
      readCell: id => cells.find(c => c.id === id) ?? null,
      sign: id => { signed.push(id); cells[0].status = 'green'; cells[0].updatedBy = 'JUDGE-BUTLER'; cellStatus = 'green'; return true; },
      setBack: () => {},
      statusOn: () => cellStatus,
      post: () => null,
      expireHolds: () => [],
      ask: () => null,
      escalate: () => null,
      answerHand: () => null,
      escalateHand: () => null,
      freshFacts: () => prFacts,
    },
    { signOnly: cellId },
  );
  const binding = bindingOf(pr, { head, title: cellId, body: '칸: ' + cellId, headRef: 'b' }, { cells, pipeline: p => pipeline.get(p) ?? [] });
  return { signed: report.signed, signRefused: report.signRefused.length, notSigned: report.notSigned.length, undoCount: undo.records.length, bound: !!binding, casesTail: mem.cases(5).map(c => c.kind + ':' + c.why) };
};

resetBytes();
const firstDecision = await decideOnce();
const firstBytes = { ...bytes };

// Add one row for this cell's PR in the stores so the second decide clears and signs the cell.
const nextAt = '2026-12-25T12:05:00.000Z';
fs.appendFileSync(targets.land, JSON.stringify({ event: 'decision', pr, head, at: nextAt }) + '\\n');
fs.appendFileSync(targets.review, JSON.stringify({ stage: 'review', id: 'rev-clear', subject: pr + '@' + head, verdict: 'pass', must: [], securityFindings: [], at: nextAt }) + '\\n');
fs.appendFileSync(targets.cellLink, JSON.stringify({ pr, action: 'attach', cells: [cellId], basis: 'files', at: nextAt, version: '0.4.28' }) + '\\n');
fs.appendFileSync(targets.undo, ${JSON.stringify(sealedUndo)});
fs.appendFileSync(targets.hold, JSON.stringify({ op: 'lift', id: 'H-TARGET', by: 'OP', at: nextAt, reason: 'pr row arrived' }) + '\\n');
fs.appendFileSync(targets.decisions, nextAt + '\\tREVIEW-' + pr + '-PROOF-OK\\t@' + head.slice(0, 12) + '\\tDIRECTOR\\tDIRECTOR\\n');
fs.appendFileSync(targets.cases, JSON.stringify({ at: nextAt, kind: 'note', subject: cellId, why: 'row-added', decidedBy: 'JUDGE-BUTLER', supervisedBy: 'JUD' }) + '\\n');

resetBytes();
const secondDecision = await decideOnce();
const secondBytes = { ...bytes };

fs.writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ firstDecision, firstBytes, secondDecision, secondBytes }));
`;

        const child = spawnSync(process.execPath, ['-e', childScript], {
          env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
          encoding: 'utf8',
          timeout: 120_000,
        });
        if (child.status !== 0) {
          return simWorldFailure(`child exited ${child.status}: ${child.stderr || child.stdout}`);
        }
        const measured = JSON.parse(readFileSync(resultPath, 'utf8')) as {
          firstDecision: { signed: string[]; signRefused: number; notSigned: number };
          firstBytes: Record<string, number>;
          secondDecision: { signed: string[]; signRefused: number; notSigned: number };
          secondBytes: Record<string, number>;
        };

        ctx.recorder.event('judge.bigStores.read', {
          storeSizes,
          firstBytes: measured.firstBytes,
          secondBytes: measured.secondBytes,
          firstSigned: measured.firstDecision.signed,
          secondSigned: measured.secondDecision.signed,
        });

        for (const [name, size] of Object.entries(storeSizes)) {
          if (size < FORTY_MB) return simWorldFailure(`store ${name} size ${size} < ${FORTY_MB}`);
          if ((measured.firstBytes[name] ?? 0) < FORTY_MB) {
            return simWorldFailure(`1st decide ${name} read ${measured.firstBytes[name] ?? 0} < ${FORTY_MB}`);
          }
          const second = measured.secondBytes[name] ?? 0;
          if (second <= 0 || second >= SECOND_READ_MAX_BYTES) {
            return simWorldFailure(`2nd decide ${name} read ${second} bytes (expected 1..${SECOND_READ_MAX_BYTES - 1})`);
          }
        }
        if (measured.firstDecision.signed.length !== 0) {
          return simWorldFailure(`expected 1st decide not to sign, got ${JSON.stringify(measured.firstDecision)}`);
        }
        if (!measured.secondDecision.signed.includes(cellId)) {
          return simWorldFailure(`expected 2nd decide to sign ${cellId}, got ${JSON.stringify(measured.secondDecision)}`);
        }

        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
