import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { decideAcquire, decideRelease, fileLeaseStore, serializeLease } from '../../../hq/lease.js';
import { pregateIdentityWriter } from '../../../kit/gate-desk/live.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReceiptLedgerShape, receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import type { SimWorldScenario } from '../types.js';

const policy = parse(readFileSync(new URL('../../worlds/packs/self-implement/pregate-receipt-to-hq-2.yaml', import.meta.url), 'utf8')).fixture as {
  former: string; owner: string; worker: string; pr: number; now: number; ttl: number;
};
const id = 'PREGATE-RECEIPT-TO-HQ-2';

export function measurePregateReceiptTransition(universe: string, seed: number) {
  const root = mkdtempSync(join(universe, 'pregate-transition-'));
  try {
    const { former, owner, worker, pr, now, ttl } = policy;
    const formerRoot = join(root, former);
    const ownerRoot = join(root, owner);
    const store = fileLeaseStore(join(root, 'lease'));
    const first = decideAcquire(null, former, now, ttl);
    if (!first.ok) throw new Error(first.reason);
    store.cas(null, serializeLease(first.next));
    const release = decideRelease(first.next, former);
    if (!release.ok) throw new Error(release.reason);
    store.cas(serializeLease(first.next), serializeLease(release.next));
    const next = decideAcquire(release.next, owner, now, ttl);
    if (!next.ok) throw new Error(next.reason);
    store.cas(serializeLease(release.next), serializeLease(next.next));

    const head = createHash('sha1').update(`pregate-${seed}`).digest('hex');
    const lane = join(formerRoot, 'lane');
    writePregateReceipt(lane, { pr, head, host: worker, status: 'LIGHT_PASS_NOT_FULL_GATE', patchIdVerbatim: head, patchId: head });
    const hq = (host: string, hostRoot: string) => {
      mkdirSync(hostRoot, { recursive: true });
      const hostPath = join(hostRoot, 'host');
      writeFileSync(hostPath, host);
      return { config: { arbiter: 'local' }, hostPath, localPath: join(hostRoot, 'hq', 'local.json'), store, now: () => now, log: () => {} };
    };
    const git = () => { throw new Error('recorded patch identity should avoid git'); };
    const shape = loadReceiptLedgerShape();
    const formerLedger = receiptLedgerPath(formerRoot, shape);
    const ownerLedger = receiptLedgerPath(ownerRoot, shape);
    const writer = pregateIdentityWriter(formerRoot, git, {
      hq: hq(former, formerRoot),
      forward: (host, row) => {
        if (host !== owner) throw new Error(`unexpected destination ${host}`);
        const { writePregateReceiptAtHq } = require('../../../self-implement/run-checkpoint.js') as typeof import('../../../self-implement/run-checkpoint.js');
        return writePregateReceiptAtHq(ownerRoot, row, shape, { hq: hq(owner, ownerRoot), forwarded: true });
      },
    });
    const note = writer.ledgerRow?.(lane);
    const outside = writer.ledgerRow?.(join(root, 'missing-lane'));
    const before = existsSync(formerLedger);
    const rows = existsSync(ownerLedger) ? readFileSync(ownerLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    return { head, pr, rows, before, note, outside };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** r1 core: an explicit `receipt put --ledger` on a host that does not hold the HQ lease writes that file, never the holder's default ledger. */
export async function measureExplicitLedgerOnNonHolder(universe: string, seed: number) {
  const root = mkdtempSync(join(universe, 'pregate-explicit-'));
  try {
    const { former, owner, pr, now, ttl } = policy;
    const formerRoot = join(root, former);
    mkdirSync(formerRoot, { recursive: true });
    const store = fileLeaseStore(join(root, 'lease'));
    const lease = decideAcquire(null, owner, now, ttl);
    if (!lease.ok) throw new Error(lease.reason);
    store.cas(null, serializeLease(lease.next));
    const hostPath = join(formerRoot, 'host');
    writeFileSync(hostPath, former);
    const head = createHash('sha1').update(`explicit-${seed}`).digest('hex');
    const ledger = join(root, 'custom', 'receipts.jsonl');
    const forwarded: string[] = [];
    const { runReceiptPut } = await import('../../../cli/receipt-cli.js');
    await runReceiptPut({ kind: 'pregate', pr: String(pr), odi: head, head, goal: 'none', status: 'GREEN', ledger }, {
      stateRoot: () => formerRoot,
      print: () => {},
      hqWrite: {
        hq: { config: { arbiter: 'local' }, hostPath, localPath: join(formerRoot, 'hq', 'local.json'), store, now: () => now, log: () => {} },
        forward: (host) => { forwarded.push(host); return { id: 'forwarded', written: true, twin: false, duplicateOf: [] }; },
      },
    });
    const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    return { head, rows, forwarded };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Pregate writes the current head receipt to the lease owner',
  async run(ctx) {
    const result = measurePregateReceiptTransition(ctx.universeRoot, ctx.seed);
    const [row] = result.rows;
    const explicit = await measureExplicitLedgerOnNonHolder(ctx.universeRoot, ctx.seed);
    const explicitOk = explicit.forwarded.length === 0 && explicit.rows.length === 1 && explicit.rows[0].head === explicit.head;
    const ok = result.rows.length === 1 && row.kind === 'pregate' && row.head === result.head && row.pr === result.pr
      && !result.before && result.outside === 'ledger skipped: receipt unreadable' && explicitOk;
    ctx.recorder.event('pregate-receipt.hq-transition', { ...result, explicit });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ ...result, explicit }), reason: explicitOk ? 'HQ receipt mismatch' : 'explicit --ledger left its file' };
  },
}];
