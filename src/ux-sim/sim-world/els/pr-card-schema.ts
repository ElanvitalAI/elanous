import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { foldCard, type CardPolicy, type PrCard } from '../../../kit/pr-card/index.js';
import { receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const first = 'a'.repeat(40), changed = 'b'.repeat(40), odi = 'c'.repeat(40);
const observed = (minute: number) => new Date(Date.UTC(2026, 11, 11, 0, minute)).toISOString();
const policy = parse(readFileSync(join(repo, 'graphs/policies/pr-card.yaml'), 'utf8')) as CardPolicy;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-CARD-SCHEMA',
  title: 'Fold landed, edge-only FAIL round 3 and missing-receipt PRs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pr-card');
    const [landed, failed, missing, manyUnmet, unconfirmed] = [1, 2, 3, 4, 5].map(pr => ctx.seed * 100 + pr);
    const write = (file: string, raw: object, append = false) => {
      mkdirSync(dirname(file), { recursive: true });
      (append ? appendFileSync : writeFileSync)(file, JSON.stringify(raw) + '\n');
    };
    const gate = (pr: number) => {
      const file = join(root, 'RES/evidence/PREGATE-GREEN', `${pr}-${first.slice(0, 12)}-sim`, 'receipt.json');
      write(file, { pr, head: first, status: 'PASS', at: observed(1), grade: 'L2', patchId: odi });
      return file;
    };
    gate(landed!);
    const heldReceipt = gate(failed!);
    const resultFile = (pr: number) => join(root, 'review-results', `pr-${pr}-${first.slice(0, 12)}.json`);
    write(resultFile(failed!), { pr: failed, reviewed: true, headCommit: first, at: observed(3), verdict: 'fail', round: 3,
      findings: [{ class: 'edge', text: 'Missing E1 evidence.' }, { class: 'edge', text: 'Missing E2 evidence.' }] });
    write(receiptLedgerPath(root), { kind: 'pregate', pr: failed, odi, head: first, status: 'GREEN', at: observed(2), ref: heldReceipt }, true);
    write(receiptLedgerPath(root), { kind: 'contract', pr: failed, goal: 'PR-CARD-SCHEMA', head: changed, odi, at: observed(4), core: ['C1'], edges: ['E1', 'E2'] }, true);
    write(receiptLedgerPath(root), { kind: 'proof', pr: failed, head: changed, odi, at: observed(4), item: 'C1', pass: true }, true);
    // must 1 scene: a goal with 60 unmet core items (the card must trim the list for size, keeping the count)
    write(receiptLedgerPath(root), { kind: 'contract', pr: manyUnmet, goal: 'MANY-UNMET', head: first, at: observed(4),
      core: Array.from({ length: 60 }, (_, i) => `CORE-ITEM-${String(i).padStart(2, '0')}-${'x'.repeat(20)}`), edges: [] }, true);
    // must 2 scene: an unconfirmed (PENDING) pregate receipt with a PASS review — never «ready»
    write(receiptLedgerPath(root), { kind: 'pregate', pr: unconfirmed, head: first, status: 'PENDING', at: observed(2) }, true);
    write(resultFile(unconfirmed!), { pr: unconfirmed, reviewed: true, headCommit: first, at: observed(3), verdict: 'pass', round: 1, findings: [] });
    write(join(root, 'land-graph/train.jsonl'), { at: observed(5), event: 'train.take', prs: [landed] }, true);
    write(join(root, 'land-graph/train.jsonl'), { at: observed(6), pr: failed, head: changed, state: 'parked', cls: 'review-fail' }, true);
    write(join(root, 'land-graph/ledger.jsonl'), { at: observed(7), pr: landed, head: first, mode: 'live', event: 'landed' }, true);
    write(join(root, 'land-graph/ledger.jsonl'), { at: observed(8), pr: missing, head: changed, mode: 'live', event: 'decision' }, true);
    write(join(root, 'land-graph/ledger.jsonl'), { at: observed(9), pr: missing, head: first, mode: 'live', event: 'landed', synthetic: true }, true);

    try {
      const validate = new Ajv2020().compile<PrCard>(parse(readFileSync(join(repo, 'graphs/_schema/pr-card.v1.schema.yaml'), 'utf8')));
      const measured = [];
      for (const [pr, route, rs, ts] of [
        [landed, 'landed', 'GREEN', 'done'],
        [failed, 'edgeFail', 'GREEN', 'parked'],
        [missing, 'noReceipt', 'NONE', 'none'],
      ] as const) {
        // 우주 도장: the child elanous goes through spawnElanousSync (the stamped launcher), never a bare Bun.spawnSync
        const child = spawnElanousSync(['--config-dir', root, 'pr', 'card', String(pr), '--json', '--expand'], { cwd: repo, stateDir: root, encoding: 'utf8' });
        assert.equal(child.status, 0, String(child.stderr));
        const { expanded, ...card } = JSON.parse(child.stdout.toString());
        const bytes = Buffer.byteLength(JSON.stringify(card));
        assert.ok(bytes <= 1500);
        assert.ok(validate(card), JSON.stringify(validate.errors));
        assert.equal(card.card, 'pr-card@1');
        assert.equal(card.pr, pr);
        assert.equal(card.receipt.s, rs);
        assert.equal(card.train.s, ts);
        assert.deepEqual({ next: card.next, owner: card.owner }, policy.routes[route]);
        const pointers = Object.values(expanded).flat() as Array<{ row: string; file: string; ref?: string; raw: string }>;
        for (const part of ['goal', 'receipt', 'review', 'train'] as const) {
          if (card[part].row) assert.ok(pointers.some(pointer => pointer.row === card[part].row));
        }
        for (const pointer of pointers) {
          assert.ok(statSync(pointer.file).isFile());
          if (pointer.ref) assert.ok(statSync(pointer.ref).isFile());
          assert.ok(JSON.parse(pointer.raw));
        }
        if (pr === failed) {
          assert.equal(card.h, changed.slice(0, 12));
          assert.equal(card.odi, odi.slice(0, 8));
          assert.deepEqual([card.review.s, card.review.round, card.review.core_open, card.review.sec4_open, card.review.edge_open], ['FAIL', 3, 0, 0, 2]);
          assert.deepEqual(card.proof, { pass: 1, fail: 0, missing: ['E1', 'E2'] });
          assert.equal(expanded.proof.length, 1);
          assert.ok(pointers.some(pointer => pointer.ref === heldReceipt));
        }
        measured.push({ pr, bytes, receipt: card.receipt.s, review: card.review.s, train: card.train.s, pointers: pointers.length });
      }
      const oversized = structuredClone(policy);
      oversized.routes.noReceipt.next = '한'.repeat(1500);
      oversized.next_chars = 1500;
      let observed = false;
      const clipped = foldCard(missing!, [], oversized, event => { observed = event.bytes > event.cap; });
      assert.ok(observed);
      assert.ok(Buffer.byteLength(JSON.stringify(clipped)) <= 1500);
      assert.ok(clipped.next.length > 0 && clipped.next.length < oversized.routes.noReceipt.next.length);
      // Terra must 1·2 — read through the real `pr card` CLI over synthetic ledgers (fixed literals)
      const cli = (pr: number) => {
        const child = spawnElanousSync(['--config-dir', root, 'pr', 'card', String(pr), '--json'], { cwd: repo, stateDir: root, encoding: 'utf8' });
        assert.equal(child.status, 0, String(child.stderr));
        return JSON.parse(child.stdout.toString()) as PrCard & { proof: { missing_trimmed?: number } };
      };
      const many = cli(manyUnmet!);
      assert.deepEqual(many.proof.missing, []);
      assert.equal(many.proof.missing_trimmed, 60);
      assert.ok(validate(many), JSON.stringify(validate.errors));
      const unconfirmedCard = cli(unconfirmed!);
      assert.equal(unconfirmedCard.receipt.s, 'PENDING');
      assert.equal(unconfirmedCard.review.s, 'PASS');
      assert.equal(unconfirmedCard.next, 'Run pregate for the PR and publish its receipt.');
      ctx.recorder.event('pr-card.fold', { measured, observed });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'PR card contract mismatch', diff: String(error) };
    }
  },
}];
