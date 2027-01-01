import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const name = '바뀐 canonical 은 work-item 조각에서 재검토하고 공유 규칙 파일은 바꾸지 않아도 된다';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-A620D771AAC50D821BD77D51-PROOF',
  title: 'Rules review append-only for changed canonical sources',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'review-repo');
    mkdirSync(join(repo, 'test'), { recursive: true });
    mkdirSync(join(repo, '.rules', 'reviews'), { recursive: true });
    mkdirSync(join(repo, 'docs'), { recursive: true });
    for (const path of ['src', 'scripts', 'node_modules']) symlinkSync(join(root, path), join(repo, path), 'dir');
    for (const path of ['forbid-external-effects.js', ['claude', 'code', 'fork', 'gate.test.ts'].join('-')]) {
      const source = path.endsWith('.js') ? 'forbid-external-effects.ts' : path;
      symlinkSync(join(root, 'test', source), join(repo, 'test', source));
    }
    writeFileSync(join(repo, 'test/rules-contract.test.ts'), readFileSync(join(root, 'test/rules-contract.test.ts')));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git('init', '-q', '-b', 'proof');
    git('config', 'user.name', 'Proof');
    git('config', 'user.email', 'proof@example.invalid');
    const rule = '---\nid: shared\nsources:\n  - docs/canonical.md\n---\n';
    const prior = '# Existing review\n- prior entry remains\n';
    const fragment = '.rules/reviews/proof.md';
    writeFileSync(join(repo, '.rules/shared.md'), rule);
    writeFileSync(join(repo, fragment), prior);
    writeFileSync(join(repo, 'docs/canonical.md'), 'old\n');
    writeFileSync(join(repo, 'docs/unrelated.md'), 'base\n');
    git('add', '.rules', 'docs');
    git('commit', '-qm', 'fixture base');
    const base = git('rev-parse', 'HEAD');
    const source = 'changed canonical\n';
    writeFileSync(join(repo, 'docs/canonical.md'), source);
    writeFileSync(join(repo, 'docs/unrelated.md'), 'unrelated PR change\n');
    const runGate = () => Bun.spawnSync(['bun', 'test', 'test/rules-contract.test.ts', '-t', name], {
      cwd: repo, env: { ...process.env, ELANOUS_GATE_BASE_SHA: base, ELANOUS_REVIEW_WORK_ITEM: 'proof' }, stdout: 'pipe', stderr: 'pipe',
    });
    const missing = runGate();
    const hash = createHash('sha256').update(source).digest('hex');
    writeFileSync(join(repo, fragment), `${prior}- rule: .rules/shared.md | sources: docs/canonical.md@sha256:${hash} | decision: reviewed; no shared rule wording change needed\n`);
    const green = runGate();
    const observed = {
      missingRejected: missing.exitCode !== 0 && missing.stderr.toString().includes(' > ' + name),
      reviewedPasses: green.exitCode === 0 && green.stderr.toString().includes(' > ' + name),
      priorPreserved: readFileSync(join(repo, fragment), 'utf8').startsWith(prior),
      ruleUnchanged: readFileSync(join(repo, '.rules/shared.md'), 'utf8') === rule,
      unrelatedPreserved: readFileSync(join(repo, 'docs/unrelated.md'), 'utf8') === 'unrelated PR change\n',
    };
    writeFileSync(join(repo, fragment), `- rule: .rules/shared.md | sources: docs/canonical.md@sha256:${hash} | decision: reviewed\n`);
    const rewritten = runGate();
    const rewriteRejected = rewritten.exitCode !== 0 && rewritten.stderr.toString().includes(' > ' + name);
    ctx.recorder.event('rules.review', { ...observed, rewriteRejected });
    return Object.values(observed).every(Boolean) && rewriteRejected ? { ok: true } : { ok: false, diff: JSON.stringify({ ...observed, rewriteRejected, missing: missing.stderr.toString(), green: green.stderr.toString(), rewritten: rewritten.stderr.toString() }) };
  },
}];
