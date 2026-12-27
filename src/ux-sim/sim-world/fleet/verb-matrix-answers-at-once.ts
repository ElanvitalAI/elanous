// VERB-MATRIX-ANSWERS-AT-ONCE — The page that shows which verb ran on which body answers within five seconds
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { persistGraphRun, withRunWriteLock } from '../../../graph-runner/runner/state-store.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import { handRuntimeNames } from '../../../graph-v2/hand-runtime-selection.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import type { VerbBodyMatrixResult } from '../../../graph-runner/verb-body-matrix.js';
import type { SimWorldScenario } from '../types.js';

const graphForVerb = (verb: string) => ['verb', verb === 'make' ? 'make-doc' : verb].join('-');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VERB-MATRIX-ANSWERS-AT-ONCE',
    title: 'The page that shows which verb ran on which body answers within five seconds',
    async run(ctx) {
      const retained = await retainedScenarios[0]!.run(ctx);
      if (!retained.ok) return retained;
      const root = ctx.universeRoot;
      const { dirs } = loadElanWorkdirPolicy();
      const runtime = handRuntimeNames()[0]!;
      const captainId = 'captain-alpha';
      const workKinds = ['watch-brief', 'decision-support', 'ops-action', 'code-pr', 'artifact', 'research-report', 'deliverable'] as const;
      const verbs = ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'] as const;
      const bodyKinds = ['main-thread', 'child-harness', 'subagent', 'mission', 'elan'] as const;

      const saveRun = (graphId: string, runId: string, startedAt: string, outputs: unknown[]) => {
        const dir = join(root, 'graph-runs', graphId);
        mkdirSync(dir, { recursive: true });
        const statePath = join(dir, `${runId}.json`);
        withRunWriteLock(statePath, () => persistGraphRun({
          statePath,
          graphId,
          runId,
          startedAt,
          dryRun: false,
          status: 'done',
          path: [graphId, 'done'],
          executed: outputs.length,
          nodes: outputs.map(output => ({ nodeId: graphId, ok: true, executed: true, output: JSON.stringify(output) })),
        } as GraphRunState));
      };

      // Seed all 7 verbs through the captain across all body kinds and work kinds, with brain info.
      const handReceipts: unknown[] = [];
      for (const [i, verb] of verbs.entries()) {
        const graphId = graphForVerb(verb);
        const bodyKind = bodyKinds[i % bodyKinds.length]!;
        const workKind = workKinds[i % workKinds.length]!;
        const runId = `cap-${verb}-${i}`;
        const bodyId = `body-${verb}-${i}`;
        const brain = { provider: `prov-${i % 2}`, model: `mod-${i}` };
        saveRun(graphId, runId, `2026-12-25T00:0${i}:00.000Z`, [{ result: { ok: true }, evidence: { brain } }]);
        const artDir = join(root, dirs.runs, captainId, 'bodies', bodyId, dirs.artifacts);
        mkdirSync(artDir, { recursive: true });
        writeFileSync(join(artDir, `verb.${verb}.json`), JSON.stringify({
          verb,
          graphId,
          runId,
          captain: captainId,
          workKind,
          body: { kind: bodyKind, id: bodyId },
          actualBrain: brain,
        }));
      }

      // Also include a hand-tab receipt through the captain.
      const watchGraphId = graphForVerb('watch');
      const handRunId = 'cap-hand-watch';
      saveRun(watchGraphId, handRunId, '2026-12-25T00:10:00.000Z', [{ result: { ok: true }, evidence: { brain: { provider: 'hand-prov', model: 'hand-mod' } } }]);
      handReceipts.push({
        evidence: {
          verb: 'watch',
          captain: captainId,
          workKind: 'watch-brief',
          body: { kind: 'hand-tab', id: 'pane-1' },
          runtime,
          childRunId: handRunId,
          actualBrain: { provider: 'hand-prov', model: 'hand-mod' },
          reason: 'verified-child-receipt',
        },
      });
      saveRun(['verb', 'on', 'hand', 'tab'].join('-'), captainId, '2026-12-25T00:10:00.000Z', handReceipts);

      // Seed extra runs so the kept summary is exercised over many runs.
      for (let i = 0; i < 40; i++) {
        const bulkId = `bulk-${i}`;
        saveRun(watchGraphId, bulkId, '2026-12-25T00:00:00.000Z', [{ result: { ok: true } }]);
        const artDir = join(root, dirs.runs, `bulk-cap-${i}`, 'bodies', `b-${i}`, dirs.artifacts);
        mkdirSync(artDir, { recursive: true });
        writeFileSync(join(artDir, 'verb.watch.json'), JSON.stringify({
          verb: 'watch',
          graphId: watchGraphId,
          runId: bulkId,
          body: { kind: 'subagent', id: `b-${i}` },
          actualBrain: { provider: 'bulk-prov', model: 'bulk-mod' },
        }));
      }

      // E1: Seed unreadable graph run AND unreadable artifact receipt.
      writeFileSync(join(root, 'graph-runs', watchGraphId, 'unreadable-run.json'), '{');
      const brokenArtDir = join(root, dirs.runs, captainId, 'bodies', 'broken-body', dirs.artifacts);
      mkdirSync(brokenArtDir, { recursive: true });
      writeFileSync(join(brokenArtDir, 'verb.verify.json'), '{');

      async function runCli(args: string[]): Promise<{ text: string; elapsedMs: number }> {
        const started = Date.now();
        const child = spawnElanousBun(args, {
          stateDir: root,
          env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        const elapsedMs = Date.now() - started;
        if (code !== 0) throw new Error(`${args.join(' ')} exited ${code}: ${err}`);
        return { text: out, elapsedMs };
      }

      // First call builds the kept summary.
      const first = await runCli(['graph', 'runs', 'verb-matrix', '--json']);
      const firstJson = JSON.parse(first.text) as VerbBodyMatrixResult;
      const summaryPath = join(root, 'graph-runs', '.verb-matrix-summary', 'default.json');
      assert.equal(existsSync(summaryPath), true, 'persisted summary file must be created');
      assert.ok(typeof firstJson.generatedAt === 'string' && !Number.isNaN(Date.parse(firstJson.generatedAt)),
        'generatedAt must be a valid ISO timestamp');

      // C1 + U1: Second call answers from the kept summary within 5 seconds and preserves generatedAt.
      const second = await runCli(['graph', 'runs', 'verb-matrix', '--json']);
      const secondJson = JSON.parse(second.text) as VerbBodyMatrixResult;
      assert.ok(second.elapsedMs < 5000, `expected < 5000ms, observed ${second.elapsedMs}ms`);
      assert.equal(secondJson.generatedAt, firstJson.generatedAt, 'warm query must answer from kept summary with same generatedAt');

      // Plain text page shows when it was made, captain + bodies (verb, body, brain), and unread count.
      const page = await runCli(['graph', 'runs', 'verb-matrix']);
      assert.ok(page.elapsedMs < 5000, `page expected < 5000ms, observed ${page.elapsedMs}ms`);
      assert.ok(page.text.includes(`Generated at: ${firstJson.generatedAt}`), 'page must show when summary was generated');
      assert.ok(page.text.includes('Captain\tWork\tVerb\tBody\tBody ID\tBrain\tRun ID'), 'page must include captain table header');
      assert.ok(page.text.includes('Unreadable records or directories: 2'), 'page must count unreadable runs');

      // C2: Captain and its bodies appear with verb, body, and brain, covering all 7 verbs.
      const cap = secondJson.captains.find(c => c.captain === captainId);
      assert.ok(cap, 'captain-alpha must appear in captains');
      for (const verb of verbs) {
        const entry = cap.bodies.find(b => b.verb === verb);
        assert.ok(entry, `captain-alpha must cover verb ${verb}`);
        assert.ok(page.text.includes(`${captainId}\t${entry.workKind}\t${verb}\t${entry.body}\t${entry.bodyId}\t${entry.brain.provider}/${entry.brain.model}`),
          `page must render captain ${captainId} with verb ${verb}, body ${entry.body}, and brain`);
      }
      assert.ok(cap.bodies.some(b => b.body === 'hand-tab' && b.brain.provider === 'hand-prov'), 'captain must include hand-tab body with brain');

      // E1: Unreadable runs are counted as unread and not left out (even from kept summary).
      assert.equal(secondJson.unreadable, 2, 'unreadable must count both broken run and broken receipt');

      // Repeated state: concurrent callers + corrupt summary recovery + unwritable summary dir.
      const concurrent = await Promise.all([
        runCli(['graph', 'runs', 'verb-matrix', '--json']),
        runCli(['graph', 'runs', 'verb-matrix', '--json']),
      ]);
      for (const c of concurrent) {
        const parsed = JSON.parse(c.text) as VerbBodyMatrixResult;
        assert.equal(parsed.unreadable, 2);
        assert.equal(parsed.generatedAt, firstJson.generatedAt);
      }

      // Corrupt summary file -> rebuilds cleanly without losing records.
      writeFileSync(summaryPath, '{');
      const rebuilt = await runCli(['graph', 'runs', 'verb-matrix', '--json']);
      const rebuiltJson = JSON.parse(rebuilt.text) as VerbBodyMatrixResult;
      assert.equal(rebuiltJson.unreadable, 2);
      assert.ok(rebuiltJson.captains.some(c => c.captain === captainId && c.bodies.length === 8));

      // Unwritable summary directory -> still answers cleanly.
      const summaryDir = join(root, 'graph-runs', '.verb-matrix-summary');
      chmodSync(summaryDir, 0o555);
      try {
        const ro = await runCli(['graph', 'runs', 'verb-matrix', '--json']);
        const roJson = JSON.parse(ro.text) as VerbBodyMatrixResult;
        assert.equal(roJson.unreadable, 2);
      } finally {
        chmodSync(summaryDir, 0o755);
      }

      ctx.recorder.event('simkit.metric', { timeMs: second.elapsedMs, tasks: 1, completed: 1, hints: 0 });
      ctx.recorder.event('verb.matrix.answers.at.once', {
        elapsedMs: second.elapsedMs,
        generatedAt: secondJson.generatedAt,
        captains: secondJson.captains.length,
        unreadable: secondJson.unreadable,
      });
      return { ok: true };
    },
  },
];

const retainedScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-MATRIX-ANSWERS-AT-ONCE',
  title: 'The matrix query serves a dated retained summary',
  async run(ctx) {
    let root = join(ctx.universeRoot, 'retained-empty-check');
    const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    delete env.ELANOUS_CONFIG_DIR;
    async function query(json = true) {
      const start = performance.now();
      const child = spawnElanousBun(['--config-dir', root, 'graph', 'verb-matrix', ...(json ? ['--json'] : [])], {
        stateDir: root, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { out, err, code, ms: performance.now() - start };
    }
    const first = await query();
    if (first.code !== 1 || JSON.parse(first.out).status !== 'pending') return { ok: false, diff: `Expected missing summary to be pending, got ${first.out} ${first.err}` };
    root = join(ctx.universeRoot, 'retained-check');
    env.ELANOUS_STATE_DIR = root;
    const graphId = 'verb-watch';
    const file = join(root, 'graph-runs', graphId, 'one.json');
    mkdirSync(join(root, 'graph-runs', graphId), { recursive: true });
    persistGraphRun({ statePath: file, graphId, runId: 'one', status: 'done',
      startedAt: '2026-12-21T00:00:00Z', path: ['done'], nodes: [], executed: 1, dryRun: false } as GraphRunState);
    writeFileSync(join(root, 'graph-runs', 'verb-watch', 'broken.json'), '{');
    const { refreshVerbMatrixSummary } = await import('../../../graph-runner/verb-body-matrix-summary.js');
    refreshVerbMatrixSummary(root);
    let result = first;
    for (let i = 0; i < 30; i++) {
      await Bun.sleep(1000);
      result = await query();
      if (result.code === 0) break;
    }
    if (result.code !== 0) return { ok: false, diff: `Summary was not generated: ${result.out} ${result.err}` };
    const summary = JSON.parse(result.out);
    if (summary.unreadable !== 1 || !Number.isFinite(Date.parse(summary.generatedAt))) return { ok: false, diff: `Expected one unreadable and a generation time, got ${result.out}` };
    // Change the source after publication: this answer must be the kept snapshot, not a live scan.
    writeFileSync(join(root, 'graph-runs', 'verb-watch', 'broken.json'), '{}');
    const again = await query();
    const retained = JSON.parse(again.out);
    const page = await query(false);
    ctx.recorder.event('verb.matrix.summary', { generatedAt: summary.generatedAt, unreadable: retained.unreadable, ms: again.ms });
    if (again.code !== 0 || retained.generatedAt !== summary.generatedAt || retained.unreadable !== 1 || again.ms >= 5000)
      return { ok: false, diff: `Expected retained summary within 5000ms, got ${again.ms}ms ${again.out} ${again.err}` };
    if (page.code !== 0 || !page.out.includes(`Summary generated at: ${summary.generatedAt}`)) return { ok: false, diff: `Page omitted generation time: ${page.out} ${page.err}` };
    return { ok: true };
  },
}];
