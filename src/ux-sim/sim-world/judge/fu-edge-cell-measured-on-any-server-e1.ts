import { Command } from 'commander';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import type { CellProof, ProveAsk } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SceneRun } from '../../../kit/undo-records/measure.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'FU-EDGE-CELL-MEASURED-ON-ANY-SERVER-E1';
const REF = 'judge/ONE-CELL-MEASURED-ON-A-SERVER';
const SCENE = 'src/ux-sim/sim-world/judge/ONE-CELL-MEASURED-ON-A-SERVER.ts';
const PACK = 'src/ux-sim/worlds/packs/judge/ONE-CELL-MEASURED-ON-A-SERVER.yaml';
const SEND = 'src/kit/send.ts';
const VERSION = '9.9.9';
const CELL = 'CELL-EDGE-RETAIN';
const UNMEASURABLE = 'CELL-EDGE-UNMEASURABLE';
const proofRef = { kind: 'sim', ref: REF, status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1',
  sim: { device: 'judge', status: 'exists' },
  core: [{ id: 'C1', claim: 'A letter leaves once', security4: 'none', proof: proofRef }],
  edges: [{ id: 'E1', case: 'A second press sends nothing', expect: 'pinned', proof: proofRef }],
  universe: [{ id: 'U1', universe: 'test', event: 'Two presses arrive', proof: proofRef }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Repeated edits to a landing line require full measurement again',
  async run(ctx) {
    const failures: string[] = [];
    const same = (what: string, seen: unknown, expected: unknown): void => {
      if (JSON.stringify(seen) !== JSON.stringify(expected)) {
        failures.push(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`);
      }
    };
    const root = mkdtempSync(join(ctx.universeRoot, `fu-edge-s${ctx.seed}-`));
    const repo = join(root, 'repo'), store = join(root, 'store'), configDir = join(root, 'config');
    setElanousConfigDir(configDir);
    try {
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]): string => {
        const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]);
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      git('init', '-q');
      const land = (subject: string, files: Record<string, string>): string => {
        const allFiles = {
          ...files,
          ...(files[SCENE] ? { [PACK]: `schema: 1\nworld: judge\nscenarios:\n  - id: ONE-CELL-MEASURED-ON-A-SERVER\n    module: ${SCENE}\n` } : {}),
        };
        for (const [path, text] of Object.entries(allFiles)) {
          mkdirSync(dirname(join(repo, path)), { recursive: true });
          writeFileSync(join(repo, path), text);
        }
        git('add', '.');
        git('commit', '-qm', subject);
        const at = git('rev-parse', 'HEAD');
        git('update-ref', 'refs/remotes/origin/main', at);
        return at;
      };
      const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
      const text = (at: string, file: string): string => existsSync(join(at, file)) ? readFileSync(join(at, file), 'utf8') : '';
      const scene = (at: string): SceneRun => {
        const send = text(at, SEND);
        return {
          status: send.includes('once') ? 'green' : 'red',
          firstRedLine: send.includes('once') ? '' : 'C1 a letter leaves once: expected 1, observed 2',
          runId: 'r',
          numbers: {},
        };
      };

      land('before', { [SEND]: `send twice\n${lines(12)}\nend\n` });
      land('A letter leaves once (#1015)', { [SEND]: `send once\n${lines(12)}\nend\n`, [SCENE]: 'scene\n' });

      addItem(VERSION, { id: CELL, title: 'Repeated landing edits', priority: 'P1', doneCriterion: 'Full run on repeated landing edit', contract });
      setItem(VERSION, CELL, { evidence: '#1015' }, 'sim');
      addItem(VERSION, { id: UNMEASURABLE, title: 'Unmeasurable cell', priority: 'P1', doneCriterion: 'Explains why unmeasurable', contract });

      let runs = 0;
      const runCli = async <T>(onHq: boolean, args: string[]): Promise<{ out: T; exitCode: number }> => {
        const cli = new Command().exitOverride();
        registerSimCommands(cli, {
          cellProof: {
            onHq,
            repo,
            root: store,
            now: () => new Date('2026-12-25T06:00:00.000Z'),
            cell: id => listChecklist(VERSION).items.find(item => item.id === id),
            register: () => {},
            onBoard: () => false,
            run: at => { runs++; return scene(at); },
          },
        });
        const captured: string[] = [], errors: string[] = [];
        const origLog = console.log, origErr = console.error;
        const origCode = process.exitCode;
        process.exitCode = undefined;
        console.log = (...items: unknown[]) => { captured.push(items.map(String).join(' ')); };
        console.error = (...items: unknown[]) => { errors.push(items.map(String).join(' ')); };
        let exitCode = 0;
        try {
          await cli.parseAsync(['sim', ...args], { from: 'user' });
          exitCode = Number(process.exitCode ?? 0);
        } finally {
          console.log = origLog;
          console.error = origErr;
          process.exitCode = origCode;
        }
        const raw = captured.at(-1);
        if (!raw) throw new Error(`sim ${args[0]} produced no output (exitCode=${exitCode}, stderr=${errors.join('; ')})`);
        return { out: JSON.parse(raw) as T, exitCode };
      };

      const askFile = join(root, 'ask.json'), proofFile = join(root, 'proof.jsonl');
      const round = async () => {
        runs = 0;
        const asked = await runCli<ProveAsk | { cell: string; cannot: string }>(true, ['prove-ask', CELL, '--version', VERSION, '--json']);
        if ('cannot' in asked.out) throw new Error(`prove-ask cannot: ${asked.out.cannot}`);
        writeFileSync(askFile, JSON.stringify(asked.out));
        const measured = await runCli<CellProof>(false, ['prove-cell', '--ask', askFile, '--json']);
        writeFileSync(proofFile, JSON.stringify(measured.out) + '\n');
        const stored = await runCli<{ cell: string; kind: string; stored: boolean; outcome?: string }>(true, ['cell-proof', '--file', proofFile, '--version', VERSION, '--json']);
        return { ask: asked.out, runs, proof: measured.out, stored: stored.out };
      };

      const first = await round();
      same('first measurement runs full suite', [!!first.ask.prior, first.runs, first.proof.outcome, first.stored.stored], [false, 3, 'proved', true]);

      land('Unrelated change below (#1016)', { [SEND]: `send once\n${lines(12)}\nnew end\n` });
      land('Unrelated change above (#1017)', { [SEND]: `top\nsend once\n${lines(12)}\nnew end\n` });
      const unrelated = await round();
      same('unrelated main changes rerun only main', [!!unrelated.ask.prior, unrelated.runs, unrelated.proof.outcome, unrelated.stored.stored], [true, 1, 'proved', true]);

      const c18 = land('First edit to landing line (#1018)', { [SEND]: `top\nsend once, by post\n${lines(12)}\nnew end\n` });
      const edit1 = await round();
      same('first edit to landing line reruns full', [!!edit1.ask.prior, edit1.runs, edit1.proof.outcome, edit1.stored.stored, edit1.proof.main], [false, 3, 'proved', true, c18]);

      const c19 = land('Second edit to same landing line (#1019)', { [SEND]: `top\nsend once, by air\n${lines(12)}\nnew end\n` });
      const edit2 = await round();
      same('second edit to same landing line reruns full and updates stored result', [!!edit2.ask.prior, edit2.runs, edit2.proof.outcome, edit2.stored.stored, edit2.proof.main], [false, 3, 'proved', true, c19]);

      const c20 = land('Scene edit (#1020)', { [SCENE]: 'scene, changed\n' });
      const sceneEdit = await round();
      same('scene edit reruns full', [!!sceneEdit.ask.prior, sceneEdit.runs, sceneEdit.proof.outcome, sceneEdit.stored.stored, sceneEdit.proof.main], [false, 3, 'proved', true, c20]);

      const unmeasurable = await runCli<{ cell: string; cannot: string }>(true, ['prove-ask', UNMEASURABLE, '--version', VERSION, '--json']);
      same('unmeasurable case explains why', [unmeasurable.exitCode, unmeasurable.out.cannot], [3, 'no pull request of the cell changed a product file on main']);

      ctx.recorder.event('fu-edge-cell-measured', {
        firstRuns: first.runs,
        unrelatedRuns: unrelated.runs,
        edit1Runs: edit1.runs,
        edit2Runs: edit2.runs,
        sceneEditRuns: sceneEdit.runs,
      });
      return failures.length ? simWorldFailure('cell-proof tracking failed', failures.join('\u2028')) : { ok: true };
    } finally {
      resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
