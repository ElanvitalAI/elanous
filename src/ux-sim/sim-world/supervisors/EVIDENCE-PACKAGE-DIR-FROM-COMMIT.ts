import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultChecklistEvidenceRunDeps, runChecklistEvidence } from '../../../cli/release-checklist-read-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { evidenceRunPlan } from '../../../release-loop/checklist-evidence-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVIDENCE-PACKAGE-DIR-FROM-COMMIT',
  title: 'An installed HQ plans a workspace package test the way the test host runs it, so a pass leaves evidence',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'evidence-package'), source = join(root, 'source'), installed = join(root, 'install', 'node_modules', 'elanous');
    try {
      const git = (...args: string[]) => { const r = gitAt(source)(args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
      for (const dir of ['src', 'apps/desktop/src']) {
        mkdirSync(join(source, dir), { recursive: true });
        writeFileSync(join(source, dir, 'a.test.ts'), '');
      }
      writeFileSync(join(source, 'apps/desktop/package.json'), '{}');
      git('init', '-q');
      git('add', '.');
      git('-c', 'user.name=sim', '-c', 'user.email=sim@example.test', 'commit', '-qm', 'seed');
      const commit = git('rev-parse', 'HEAD');
      // The installed package ships the sources but no workspace package.json and no .git.
      mkdirSync(join(installed, 'apps/desktop/src'), { recursive: true });
      const install = (sha: string) => writeFileSync(join(root, 'install', 'install.json'), JSON.stringify({ version: '0.9.1', commit: sha }));

      const evidence: string[] = [];
      const run = (command: string) => {
        const before = evidence.length, sent: string[] = [];
        const result = runChecklistEvidence('0.9.1', 'SIM-CELL', {
          ...defaultChecklistEvidenceRunDeps('SIM', () => true, { treeRoot: installed, hqRepo: source }),
          readItem: () => ({ id: 'SIM-CELL', title: `완료 경계 증거 명령: ${command}`, status: 'yellow', updatedAt: '', updatedBy: 'SIM' }),
          localHost: () => 'sim-hq', registryHosts: () => [{ key: 'sim-test', host: 'sim-test' }], hostHealth: () => null,
          execute: () => { throw new Error('The HQ never runs a test'); },
          appendEvidence: (_version, _item, line) => { evidence.push(line); }, log: () => {}, logDispatch: () => {}, remoteEventObserved: () => true,
          // The test host plans the same argv on its own full checkout.
          dispatch: request => {
            sent.push(request.argv.slice(2).join(' '));
            const plan = evidenceRunPlan(source, request.argv);
            if ('refused' in plan) return { kind: 'ran', rc: 1, receipt: null, outputTail: plan.refused };
            return { kind: 'ran', rc: 0, outputTail: '', receipt: { ...request, selfReportedHost: request.host, command: request.argv.join(' '), rc: 0, durationMs: 1,
              at: '2026-01-01T00:00:00.000Z', ...(plan.packageDir === null ? {} : { cwd: plan.packageDir }) } };
          },
        });
        return { rc: result.rc, lines: evidence.length - before, sent };
      };
      install(commit);
      const [rootTest, appTest] = ['src/a.test.ts', 'apps/desktop/src/a.test.ts'];
      assert.deepEqual(run(`bun test ${rootTest}`), { rc: 0, lines: 1, sent: [rootTest] }, 'a root test is unchanged');
      assert.deepEqual(run(`bun test ${appTest}`), { rc: 0, lines: 1, sent: [appTest] }, 'a package test leaves its evidence');
      assert.deepEqual(run(`bun test ${appTest} ${rootTest}`), { rc: 0, lines: 1, sent: [appTest, rootTest] }, 'a spanning command runs once per package');
      install('d'.repeat(40));
      for (const path of [rootTest, appTest]) assert.throws(() => run(`bun test ${path}`), /unreadable/, 'an unreadable commit is never read as «no package»');
      assert.equal(evidence.length, 3, 'a refused plan adds no evidence');
      ctx.recorder.event('evidence-package-dir', { commit });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'package evidence', diff: String(error) };
    }
  },
}];
