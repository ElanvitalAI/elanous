import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';
import { salvagePush, type SalvageReceipt } from '../../../worker/capsule-salvage-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'CHILD-HARNESS-HARVEST-PR';
export const simWorldScenarios: readonly SimWorldScenario[] = ['success', 'ratchet-red', 'isolation-red'].map(edge => ({
  id: `GOAL-${cell}-PROOF${edge === 'success' ? '' : '-' + edge.toUpperCase()}`,
  title: `Child harness harvest: ${edge}`,
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'harvest-'));
    const repo = join(root, 'repo'), remote = join(root, 'remote.git');
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const put = (path: string, content: string) => writeFileSync(join(repo, path), content);
    try {
      for (const path of ['scripts/ratchets', 'test', 'src/ux-sim/sim-world/supervisors', 'src/ux-sim/worlds/expect/supervisors']) mkdirSync(join(repo, path), { recursive: true });
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.name', 'Sim']);
      git(['config', 'user.email', 'sim@example.invalid']);
      git(['init', '-q', '--bare', remote]);
      git(['remote', 'add', 'origin', remote]);
      put('scripts/ci-typecheck-changed.ts', 'process.exit(0);');
      put('scripts/ratchets/always-ratchets.test.ts', "import {test,expect} from 'bun:test'; test('synthetic ratchet',()=>expect(true).toBe(true));");
      put('test/rules-contract.test.ts', "import {test,expect} from 'bun:test'; test('synthetic contract',()=>expect(true).toBe(true));");
      put('scripts/ci-isolation-hardcode-gate.ts', 'process.exit(0);');
      git(['add', '.']); git(['commit', '-qm', 'base']);
      const base = git(['rev-parse', 'HEAD']);
      git(['push', '-q', 'origin', 'main']);
      const hooks = installCapsulePush(repo);
      const proof = `src/ux-sim/sim-world/supervisors/GOAL-${cell}-PROOF.ts`;
      put(proof, '// synthetic proof payload');
      put(`src/ux-sim/worlds/expect/supervisors/GOAL-${cell}-PROOF.json`, '{}');
      if (edge === 'ratchet-red') put('scripts/ratchets/always-ratchets.test.ts', "import {test,expect} from 'bun:test'; test('POLICY-CONSTANTS-RATCHET passes',()=>expect(true).toBe(true)); test('synthetic ratchet',()=>expect(false).toBe(true));");
      if (edge === 'isolation-red') put('scripts/ci-isolation-hardcode-gate.ts', 'process.exit(1);');
      const rows: SalvageReceipt[] = [];
      const prs: { title: string; body: string }[] = [];
      const result = salvagePush({ id: 'synthetic', goal: 'Harvest a patch', goalId: cell, baseSha: base,
        end: { state: 'blocked', reason: 'done without artifact', turns: 1, sessionId: null, reply: '' },
        policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: '[OP]' },
        record: row => rows.push(row), ops: { git, openDraftPr(pr) { prs.push(pr); return 'https://example.invalid/pull/1'; } },
      });
      const refs = git(['--git-dir', remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads']);
      const feedback = pushFeedback(hooks);
      ctx.recorder.event('harvest', { edge, result, rows, refs, feedback });
      if (edge === 'success') {
        if (!result.pushed || !result.prUrl || !prs[0]?.title.endsWith(`(${cell})`) || !prs[0].body.includes(proof)
          || !prs[0].body.includes('worlds/expect') || !refs.includes('capsule/synthetic') || feedback) return simWorldFailure('Successful harvest must publish the checked patch with cell and proof references.');
      } else if (result.pushed || prs.length || refs !== 'main' || !rows.some(row => row.stage === 'autopsy')
        || !feedback?.message.includes('harvest-autopsy')
        // The body repairs what the message names, so it names the failing test and no passing one.
        || (edge === 'ratchet-red' && (!feedback.message.includes('(fail) synthetic ratchet') || /POLICY-CONSTANTS|\(pass\)/.test(feedback.message)))) return simWorldFailure('RED must leave the remote unchanged and record an autopsy.');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
