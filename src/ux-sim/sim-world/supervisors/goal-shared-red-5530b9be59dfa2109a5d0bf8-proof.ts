// Evidence for the repository numeric-policy ratchet and its non-destructive check.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectCodeTokens, findUnreadNumericKeys, ROOT, runPolicyUnreadNumbersGate } from '../../../../scripts/ratchets/policy-unread-numbers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-5530B9BE59DFA2109A5D0BF8-PROOF',
  title: 'Unread numeric policy ratchet and preserved unrelated changes',
  async run(ctx) {
    const messages: string[] = [];
    const gate = runPolicyUnreadNumbersGate({ cwd: ROOT, log: m => messages.push(m), error: m => messages.push(m) });
    if (gate !== 0) return simWorldFailure('repo-gate-failed', messages.join(' | '));
    const tokens = collectCodeTokens(ROOT);
    for (const policy of ['guardian-daily-golden.yaml', 'hq-maint-event.yaml']) {
      const unread = findUnreadNumericKeys(readFileSync(join(ROOT, 'graphs/policies', policy), 'utf8'), tokens);
      if (unread.length !== 0) return simWorldFailure('target-policy-unread', `${policy}: ${unread.join(', ')}`);
    }

    // A proposed unrelated edit must survive both failing and passing checks byte-for-byte.
    const root = join(ctx.universeRoot, 'policy-proof');
    for (const dir of ['graphs/policies', 'scripts/ratchets', 'src']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'scripts/ratchets/policy-unread-numbers.baseline.json'), '{}\n');
    writeFileSync(join(root, 'graphs/policies/example.yaml'), 'limits:\n  proof_unread_limit: 7\n');
    const unrelated = join(root, 'src/unrelated.ts');
    writeFileSync(unrelated, 'export const unrelatedChange = "preserve me";\n');
    const errors: string[] = [];
    const check = () => runPolicyUnreadNumbersGate({ cwd: root, log: () => {}, error: m => errors.push(m) });
    if (check() !== 1 || !errors.join('\n').includes('graphs/policies/example.yaml#limits.proof_unread_limit')) {
      return simWorldFailure('unread-not-refused', errors.join(' | '));
    }
    writeFileSync(join(root, 'src/reader.ts'), 'export const read = (p: { proof_unread_limit: number }) => p.proof_unread_limit;\n');
    if (check() !== 0 || check() !== 0) return simWorldFailure('consumed-key-not-green', errors.join(' | '));
    if (readFileSync(unrelated, 'utf8') !== 'export const unrelatedChange = "preserve me";\n') {
      return simWorldFailure('unrelated-change-modified', 'unrelated edit changed during gate checks');
    }
    ctx.recorder.event('policy-proof', { repoGate: gate, targetsUnread: 0, unrelatedPreserved: true });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 4 });
    return { ok: true };
  },
}];
