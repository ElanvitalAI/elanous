import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { crownRecordInput, decisionBusPolicyOf, syncDecisionBus } from '../../../kit/decision-bus/index.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { decisionBusSync } from '../../../loops/trigger-nodes.js';
import { readBus } from '../../../op-context-bus/bus.js';

// Real first-parent git history and real bus, confined to a disposable sim universe.
for (const engine of ['legacy', 'graph'] as const) test(`bulk decision bus drains without loss or duplicate: ${engine}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-decision-bulk-'));
  try {
    const repo = join(root, 'repo'); const stateRoot = join(root, 'state');
    mkdirSync(join(repo, 'docs/conductor'), { recursive: true }); mkdirSync(stateRoot);
    const git = gitAt(repo, { timeoutMs: 30_000 });
    const must = (args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}`); };
    must(['init', '-q', '-b', 'main']);
    const now = new Date();
    const rows = Array.from({ length: 83 }, (_, i) => `| ${i} | unique decision ${i} | «quote ${i}» |\n`).join('');
    writeFileSync(join(repo, 'docs/conductor/BULK.md'), `# Test\n\n## 변경 이력\n\n| ID | 무엇 | 왜 |\n|---|---|---|\n${rows}`);
    must(['add', 'docs']); must(['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'bulk']);
    const graph = readGraphFile(join(import.meta.dir, '../../../../graphs/triggers/decision-bus.yaml')) as { nodes: Array<{ input?: Record<string, unknown> }> };
    const input: Record<string, unknown> = { ...graph.nodes.find(n => n.input)!.input!, ref: 'main' };
    expect(input.max_per_tick).toBe(40);
    const policy = decisionBusPolicyOf(input);
    const ledger = new DecisionLedger({ stateDir: stateRoot, now: () => now, resolveVersion: () => ({ released: '0.3.39', dev: '0.3.40-dev.0', codename: null }) });
    for (let i = 0; i < 2; i++) {
      const relay = crownRecordInput({ summary: `ledger bulk ${i}`, quote: `ledger quote ${i}`, at: now.toISOString(), doc: 'docs/conductor/BULK.md', seat: 'OP' });
      ledger.importRecorded(relay.input, undefined, { kind: 'imported', source: relay.source }, relay.note);
    }
    const sweep = async () => engine === 'legacy'
      ? syncDecisionBus({ stateRoot, policy, now, git, decisions: () => ledger.list({ status: 'decided' }) })
      : await decisionBusSync({ runId: 'sim-bulk', input: { stage: 'live', window: now.toISOString(), vars: { stateRoot, seatState: join(stateRoot, 'seat-state') } } as never, nodeInput: input }, { now, git }) as unknown as ReturnType<typeof syncDecisionBus>;
    for (const [posted, duplicate, deferred, total, ledgerPosted, ledgerDuplicate] of [[38, 0, 45, 40, 2, 0], [40, 38, 5, 80, 0, 2], [5, 78, 0, 85, 0, 2], [0, 83, 0, 85, 0, 2]]) {
      const result = await sweep();
      expect([result.ledger.posted, result.ledger.duplicate]).toEqual([ledgerPosted, ledgerDuplicate]);
      expect({ posted: result.docs.posted, duplicate: result.docs.duplicate, deferred: result.deferred, rows: result.docs.rows }).toEqual({ posted, duplicate, deferred, rows: 83 });
      const items = readBus(stateRoot, 'HQ');
      expect(items.length).toBe(total);
      expect(new Set(items.map(item => item.dedupeKey)).size).toBe(total);
    }
    const final = readBus(stateRoot, 'HQ');
    for (let i = 0; i < 83; i++) expect(final.filter(item => item.body.includes(`unique decision ${i} ·`)).length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
