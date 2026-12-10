import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import { livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { runReceiptPut } from '../../../cli/receipt-cli.js';
import type { SimWorldScenario } from '../types.js';

const body = '## CONTRACT\n```yaml\ncontract: goal-contract@1\ngoal: goal-life-chain\ncore:\n  - id: C1\n    claim: retain identity\n    security4: none\n    proof: { kind: test, ref: test/example.test.ts, status: exists }\nedges: []\nedges_none_reason: none\n```\n';

function scenario(id: string): SimWorldScenario {
  return {
    id,
    title: 'Goal contract follows one identity through main-only head changes and landing',
    async run({ universeRoot, recorder }) {
      const root = mkdtempSync(join(universeRoot, 'goal-life-'));
      const repo = join(root, 'repo'); const stateRoot = universeRoot; const tools = join(root, 'tools');
      mkdirSync(repo); mkdirSync(tools); mkdirSync(join(stateRoot, 'land-graph', 'train-receipts'), { recursive: true });
      const git = (...args: string[]) => {
        const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'base'), 'base\n'); git('add', 'base'); git('commit', '-qm', 'base');
      git('remote', 'add', 'origin', repo); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      git('checkout', '-qb', 'change'); writeFileSync(join(repo, 'own'), 'own change\n'); git('add', 'own'); git('commit', '-qm', 'own');
      let head = git('rev-parse', 'HEAD');
      const identity = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy });
      const first = identity.of(head);
      if (!first.ok) return { ok: false, diff: `initial identity: ${first.reason}` };
      const deps = {
        stateRoot,
        prNow: async () => ({ number: 17, head, state: 'OPEN', draft: false, base: 'main', body }),
        receipt: () => ({ dir: 'green' }), reviewHold: () => ({ admit: true, via: 'clear' }),
      } as unknown as LandDeps;
      const quotedRepo = `'${repo.replaceAll("'", "'\\''")}'`;
      writeFileSync(join(tools, 'op-direct-land-v2.sh'), `set -e\ngit -C ${quotedRepo} checkout -q main\ngit -C ${quotedRepo} merge -q --no-ff -m 'land (#17)' change\n`);
      const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), {
        stateRoot, seatState: root, tools, repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'),
        predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
      }, (line) => recorder.event('land-log', { line }), deps);
      if (!ports.verifyReceipt) return { ok: false, diff: 'live receipt verification unavailable' };
      const heads = [head];
      for (let i = 0; i <= 3; i++) {
        git('update-ref', 'refs/pull/17/head', head);
        // proof and pregate receipts of this head go through the one put door (RECEIPT-LEDGER-ONE) — twins of one own diff fold
        for (const [kind, status] of [['proof', 'pass'], ['pregate', 'GREEN']] as const) {
          await runReceiptPut({ kind, status, pr: '17', odi: first.patchId, head, goal: 'goal-life-chain', ledger: join(stateRoot, 'land-graph', 'receipts.jsonl') }, { print: (line) => recorder.event('receipt-put', { line }) });
        }
        const verified = await ports.verifyReceipt({ pr: 17, head, files: ['own'], changedLines: 1, priorRefusals: 0, receipt: 'green' });
        if ('why' in verified) return { ok: false, diff: `boarding: ${verified.why}` };
        if (i === 3) break;
        git('checkout', '-q', 'main'); writeFileSync(join(repo, `main-${i}`), `upstream ${i}\n`);
        git('add', `main-${i}`); git('commit', '-qm', `main ${i}`);
        git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
        git('checkout', '-q', 'change'); git('merge', '--no-edit', '-q', 'main');
        head = git('rev-parse', 'HEAD'); heads.push(head);
        const next = identity.of(head);
        if (!next.ok || next.patchId !== first.patchId) return { ok: false, diff: 'main-only merge changed own diff identity' };
      }
      await runReceiptPut({ kind: 'review', status: 'pass', pr: '17', odi: first.patchId, head, goal: 'goal-life-chain', ledger: join(stateRoot, 'land-graph', 'receipts.jsonl') }, { print: (line) => recorder.event('receipt-put', { line }) });
      const main = git('rev-parse', 'main');
      const landed = await ports.land({ pr: 17, head, files: ['own'], changedLines: 1, priorRefusals: 0, receipt: 'green' }, { main, commit: head, prs: { '17': head }, checks: 'fixture' });
      const ledger = join(stateRoot, 'land-graph', 'receipts.jsonl');
      const rows = readReceiptRows<{ kind: string; goal: string; pr: number; odi: string; id: string }>(ledger);
      const kinds = rows.map(row => row.kind);
      // all six kinds on one {goal, pr, odi} chain: train/land from the live train · proof/pregate/review through the put door
      const required = ['contract', 'proof', 'pregate', 'review', 'train', 'land'];
      const chain = rows.every(row => row.goal === 'goal-life-chain' && row.pr === 17 && row.odi === first.patchId && row.id.startsWith(`${row.kind}:${first.patchId.slice(0, 8)}:`));
      const merged = git('merge-base', '--is-ancestor', head, 'main') === '';
      const ok = landed.landed && merged && heads.length === 4 && new Set(heads).size === 4 && chain && required.every(kind => kinds.includes(kind));
      recorder.event('life-chain-observed', { kinds, heads, odi: first.patchId, merged, ledger });
      recorder.event('done-when', { cell: 'LEDGER-ONE-ID-CHAIN', synthetic: true, pass: ok, chain, heads: heads.length, kinds });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ kinds, required, chain, merged, landed: landed.landed }) };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario('GOAL-LIFE-CHAIN'), scenario('GOAL-LIFE-CHAIN-EDGE')];
