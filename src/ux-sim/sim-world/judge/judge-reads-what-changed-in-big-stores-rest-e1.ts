// JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-E1 — Judge reads a big store whole once when rewritten, cut shorter, or moved aside, and ignores a half-written last line
import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const H_A = 'a'.repeat(40);
const H_B = 'b'.repeat(40);
const H_C = 'c'.repeat(40);
const H_D = 'd'.repeat(40);
const H_E = 'e'.repeat(40);

const row = (pr: number, head: string) => `${JSON.stringify({ event: 'landed', pr, head })}\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-E1',
    title: 'Judge reads a big store whole once when rewritten, cut shorter, or moved aside, and ignores a half-written last line',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'big-store');
      const land = join(root, 'land-graph', 'ledger.jsonl');
      mkdirSync(dirname(land), { recursive: true });

      const buildRows = (count: number, headFor: (pr: number) => string) =>
        Array.from({ length: count }, (_, i) => row(i + 1, headFor(i + 1))).join('');

      // 1. Initial full read of a big store (> 200 rows) followed by an unchanged read
      writeFileSync(land, buildRows(200, () => H_A));
      const initialSize = statSync(land).size;
      const first = indexLandLedger(land);
      if (first.kind !== 'full' || first.bytesRead < initialSize || first.rows().length !== 200) {
        return simWorldFailure('initial full read', JSON.stringify({ kind: first.kind, bytesRead: first.bytesRead, initialSize, rows: first.rows().length }));
      }
      const same = indexLandLedger(land);
      if (same.kind !== 'same' || same.bytesRead >= initialSize) {
        return simWorldFailure('unchanged store stays incremental', JSON.stringify({ kind: same.kind, bytesRead: same.bytesRead, initialSize }));
      }

      // 2a. Rewritten in-place with the exact same size, head, and tail (row 100 in the middle changed)
      writeFileSync(land, buildRows(200, pr => (pr === 100 ? H_B : H_A)));
      const inPlaceSize = statSync(land).size;
      if (inPlaceSize !== initialSize) {
        return simWorldFailure('fixture must preserve byte size', `${inPlaceSize} !== ${initialSize}`);
      }
      const rewrittenInPlace = indexLandLedger(land);
      if (rewrittenInPlace.bytesRead !== inPlaceSize) {
        return simWorldFailure('in-place rewrite: expected one whole read', `expected ${inPlaceSize} bytes, observed ${rewrittenInPlace.bytesRead}`);
      }
      if (rewrittenInPlace.kind !== 'full' || rewrittenInPlace.bytesRead < inPlaceSize || rewrittenInPlace.landedHead(100) !== H_B) {
        return simWorldFailure('in-place same-size rewrite read whole once', JSON.stringify({ kind: rewrittenInPlace.kind, bytesRead: rewrittenInPlace.bytesRead, head100: rewrittenInPlace.landedHead(100) }));
      }

      // 2b. Rewritten atomically via tmp + rename
      const tmp = `${land}.tmp`;
      writeFileSync(tmp, buildRows(200, pr => (pr === 100 ? H_C : H_A)));
      renameSync(tmp, land);
      const atomicSize = statSync(land).size;
      const rewrittenAtomic = indexLandLedger(land);
      if (rewrittenAtomic.bytesRead !== atomicSize) {
        return simWorldFailure('atomic rewrite: expected one whole read', `expected ${atomicSize} bytes, observed ${rewrittenAtomic.bytesRead}`);
      }
      if (rewrittenAtomic.kind !== 'full' || rewrittenAtomic.bytesRead < atomicSize || rewrittenAtomic.landedHead(100) !== H_C) {
        return simWorldFailure('atomic rewrite read whole once', JSON.stringify({ kind: rewrittenAtomic.kind, bytesRead: rewrittenAtomic.bytesRead, head100: rewrittenAtomic.landedHead(100) }));
      }

      // 3. Cut shorter (truncated) between two decisions
      writeFileSync(land, buildRows(10, () => H_D));
      const shortSize = statSync(land).size;
      const truncated = indexLandLedger(land);
      if (truncated.bytesRead !== shortSize) {
        return simWorldFailure('truncation: expected one whole read', `expected ${shortSize} bytes, observed ${truncated.bytesRead}`);
      }
      if (truncated.kind !== 'full' || truncated.bytesRead < shortSize || truncated.rows().length !== 10 || truncated.landedHead(1) !== H_D || truncated.landedHead(100) !== null) {
        return simWorldFailure('truncated store read whole once', JSON.stringify({ kind: truncated.kind, bytesRead: truncated.bytesRead, rows: truncated.rows().length, head1: truncated.landedHead(1), head100: truncated.landedHead(100) }));
      }

      // 4. Moved aside between two decisions, then replaced
      renameSync(land, `${land}.aside`);
      const missing = indexLandLedger(land);
      if (missing.kind !== 'missing' || missing.rows().length !== 0 || missing.landedHead(1) !== null) {
        return simWorldFailure('moved-aside store reports empty missing', JSON.stringify({ kind: missing.kind, rows: missing.rows().length }));
      }
      writeFileSync(land, buildRows(5, () => H_E));
      const newSize = statSync(land).size;
      const replaced = indexLandLedger(land);
      if (replaced.bytesRead !== newSize) {
        return simWorldFailure('replacement: expected one whole read', `expected ${newSize} bytes, observed ${replaced.bytesRead}`);
      }
      if (replaced.kind !== 'full' || replaced.bytesRead < newSize || replaced.rows().length !== 5 || replaced.landedHead(1) !== H_E) {
        return simWorldFailure('store replaced after move-aside read whole once', JSON.stringify({ kind: replaced.kind, bytesRead: replaced.bytesRead, rows: replaced.rows().length, head1: replaced.landedHead(1) }));
      }

      // 5. Last line is half written -> read whole once and half line is not taken as a row
      const halfLine = `{"event":"landed","pr":6,"head":"${H_B.slice(0, 12)}`;
      writeFileSync(land, buildRows(5, () => H_A) + halfLine);
      const halfSize = statSync(land).size;
      const withHalf = indexLandLedger(land);
      if (withHalf.bytesRead !== halfSize + 64) {
        return simWorldFailure('half-line rewrite: expected one whole read plus 64 fingerprint bytes', `expected ${halfSize + 64} bytes, observed ${withHalf.bytesRead}`);
      }
      if (withHalf.kind !== 'full' || withHalf.bytesRead < halfSize || withHalf.rows().length !== 5 || withHalf.landedHead(6) !== null) {
        return simWorldFailure('half-written last line ignored on full read', JSON.stringify({ kind: withHalf.kind, bytesRead: withHalf.bytesRead, rows: withHalf.rows().length, head6: withHalf.landedHead(6) }));
      }

      // 6. E1 pin: completing the half line and appending a new row stays incremental
      appendFileSync(land, `${H_B.slice(12)}"}\n${row(7, H_C)}`);
      const appended = indexLandLedger(land);
      if (appended.kind !== 'append' || appended.rows().length !== 7 || appended.landedHead(6) !== H_B || appended.landedHead(7) !== H_C) {
        return simWorldFailure('incremental append after half line', JSON.stringify({ kind: appended.kind, rows: appended.rows().length, head6: appended.landedHead(6), head7: appended.landedHead(7) }));
      }

      ctx.recorder.event('judge.big-store.rest-e1', {
        inPlaceKind: rewrittenInPlace.kind,
        atomicKind: rewrittenAtomic.kind,
        truncatedKind: truncated.kind,
        replacedKind: replaced.kind,
        halfKind: withHalf.kind,
        halfRows: withHalf.rows().length,
        appendedKind: appended.kind,
      });
      return { ok: true };
    },
  },
];
