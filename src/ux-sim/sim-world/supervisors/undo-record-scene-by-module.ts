// UNDO-RECORD-SCENE-BY-MODULE — Undo records find a scene that its pack names only through the module of a neighbour
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { assessRow } from '../../../kit/undo-records/assessment.js';
import { currentHashes, readUndoStore, rowTextHash } from '../../../kit/undo-records/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'UNDO-RECORD-SCENE-BY-MODULE';
const proof = { kind: 'sim', ref: `supervisors/${id}`, status: 'exists' };
const contract = {
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'undo record scene lookup by neighbour module', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'zero or duplicate exports refused with scene name', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'shipped undo-measure writes and invalidates on change', proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'Undo records find a scene that its pack names only through the module of a neighbour',
    async run(ctx) {
      const root = join(ctx.universeRoot, `undo-by-mod-${ctx.seed}`);
      const repo = join(root, 'repo');
      const previous = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      const previousState = process.env.ELANOUS_STATE_DIR;
      const previousStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      const failures: string[] = [];
      const check = (part: string, label: string, got: unknown, want: unknown) => {
        if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${part}: ${label}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}`);
      };
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {
        encoding: 'utf8',
        env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      const put = (path: string, text: string) => {
        const target = join(repo, path);
        mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true });
        writeFileSync(target, text);
      };

      try {
        mkdirSync(repo, { recursive: true });
        git('init', '-q');
        put('src/product.ts', 'export const n = 1;\n');
        put('src/ux-sim/sim-world/demo/helper.ts', 'export const helperVal = 1;\n');
        put(
          'src/ux-sim/sim-world/demo/neighbour.ts',
          "import './helper.js';\n// COMMENT_ONLY\nexport const simWorldScenarios = [\n  { id: 'NEIGHBOUR', run: async () => ({ ok: true }) },\n  { id: 'BY_MODULE', run: async () => ({ ok: true }) },\n  { id: 'BY_MODULE_EXTRA', run: async () => ({ ok: true }) },\n];\n",
        );
        put('src/ux-sim/worlds/packs/demo/NEIGHBOUR.yaml', 'scenarios:\n  - id: NEIGHBOUR\n    module: src/ux-sim/sim-world/demo/neighbour.ts\n');
        git('add', '.');
        git('commit', '-qm', 'fixture (#1001)');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        const mainCommit = git('rev-parse', 'HEAD');

        // C1: currentHashes finds the one module of a scene registered only through a neighbour's module
        const byModuleHashes = currentHashes(repo, mainCommit, 'demo/BY_MODULE', ['src/product.ts']);
        check('C1', 'by-module sceneFiles keys', Object.keys(byModuleHashes.sceneFiles).sort(), [
          'src/ux-sim/sim-world/demo/helper.ts',
          'src/ux-sim/sim-world/demo/neighbour.ts',
          'src/ux-sim/worlds/packs/demo/NEIGHBOUR.yaml#NEIGHBOUR',
        ]);

        // E1: scene with a row of its own gives the same hashes as before
        const ownHashes = currentHashes(repo, mainCommit, 'demo/NEIGHBOUR', ['src/product.ts']);
        check('E1', 'own-row sceneFiles keys', Object.keys(ownHashes.sceneFiles).sort(), [
          'src/ux-sim/sim-world/demo/helper.ts',
          'src/ux-sim/sim-world/demo/neighbour.ts',
          'src/ux-sim/worlds/packs/demo/NEIGHBOUR.yaml#NEIGHBOUR',
        ]);

        // E1: missing or comment-only scene id is refused with its name
        for (const missingId of ['MISSING', 'COMMENT_ONLY']) {
          let errMsg = '';
          try { currentHashes(repo, mainCommit, `demo/${missingId}`, ['src/product.ts']); }
          catch (err) { errMsg = err instanceof Error ? err.message : String(err); }
          check('E1', `refused ${missingId} with name`, errMsg.includes(`demo/${missingId}`), true);
        }

        // U1: shipped sim undo-measure measures demo/BY_MODULE and writes a record
        const state = join(root, 'state');
        const boardRoot = join(root, 'board');
        const version = '9.9.32';
        const folder = join(boardRoot, 'release', version);
        process.env.ELANOUS_STATE_DIR = boardRoot;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        setElanousConfigDir(boardRoot);
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'checklist.json'), JSON.stringify({
          version, released: '', dev: 'test', history: [],
          items: [{ id: 'C-BY-MOD', title: 'C-BY-MOD', status: 'yellow', evidence: '#1001 landed', contract, updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'sim' }],
        }));
        const patch = 'diff --git a/src/product.ts b/src/product.ts\n--- a/src/product.ts\n+++ b/src/product.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n';
        const proposalFile = join(root, 'proposal.json');
        const rowText = 'measure by neighbour module';
        writeFileSync(proposalFile, JSON.stringify({
          version,
          rows: [{ cell: 'C-BY-MOD', row: 'C1', text: rowText, scene: 'demo/BY_MODULE', parts: [{ text: 'undo', patch }] }],
        }));

        let calls = 0;
        const output: string[] = [];
        const errors: string[] = [];
        const cli = new Command().exitOverride();
        registerSimCommands(cli, {
          undoMeasure: {
            repo,
            stateRoot: state,
            onHq: false,
            evidenceOf: () => '#1001 landed',
            ports: {
              run(checkout) {
                calls++;
                const changed = readFileSync(join(checkout, 'src/product.ts'), 'utf8').includes('= 2');
                return { status: changed ? 'red' : 'green', firstRedLine: changed ? 'expected 1 observed 2' : '', runId: `run-${calls}`, numbers: {} };
              },
            },
          },
        });
        const oldLog = console.log;
        const oldErr = console.error;
        const oldExit = process.exitCode;
        console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
        console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
        try {
          await cli.parseAsync(['sim', 'undo-measure', '--file', proposalFile, '--json'], { from: 'user' });
        } finally {
          console.log = oldLog;
          console.error = oldErr;
          process.exitCode = oldExit ?? 0;
        }
        check('U1', 'command produced output', output.length > 0, true);
        const records = readUndoStore(state).records;
        check('C1/U1', 'stored record count', records.length, 1);
        check('C1/U1', 'stored record scene and verdict', records[0] ? [records[0].scene, records[0].without] : [], ['demo/BY_MODULE', 'red']);

        const rowObj = { id: 'C1', cell: 'C-BY-MOD', textHash: rowTextHash(rowText), scene: 'demo/BY_MODULE', parts: [{ text: 'undo' }] };
        const initialAssessment = assessRow(rowObj, () => currentHashes(repo, mainCommit, 'demo/BY_MODULE', ['src/product.ts']), records);
        check('U1', 'record holds on initial main', initialAssessment.proven, true);

        // U1: record no longer holds after the module changes
        put(
          'src/ux-sim/sim-world/demo/neighbour.ts',
          "import './helper.js';\nexport const simWorldScenarios = [\n  { id: 'NEIGHBOUR', run: async () => ({ ok: true }) },\n  { id: 'BY_MODULE', run: async () => ({ ok: false }) },\n];\n",
        );
        git('commit', '-qam', 'modify module');
        const modChangedCommit = git('rev-parse', 'HEAD');
        const afterModAssessment = assessRow(rowObj, () => currentHashes(repo, modChangedCommit, 'demo/BY_MODULE', ['src/product.ts']), records);
        check('U1', 'record invalidated after module change', afterModAssessment.proven, false);

        // U1: record no longer holds after the neighbour pack row changes
        git('reset', '--hard', mainCommit);
        put('src/ux-sim/worlds/packs/demo/NEIGHBOUR.yaml', 'scenarios:\n  - id: NEIGHBOUR\n    module: src/ux-sim/sim-world/demo/neighbour.ts\n    faults: [slow]\n');
        git('commit', '-qam', 'modify neighbour pack row');
        const packChangedCommit = git('rev-parse', 'HEAD');
        const afterPackAssessment = assessRow(rowObj, () => currentHashes(repo, packChangedCommit, 'demo/BY_MODULE', ['src/product.ts']), records);
        check('U1', 'record invalidated after pack row change', afterPackAssessment.proven, false);

        // E1: two modules exporting the same scene id are refused with the scene name
        put('src/ux-sim/sim-world/demo/second.ts', "export const simWorldScenarios = [{ id: 'BY_MODULE', run: async () => ({ ok: true }) }];\n");
        put('src/ux-sim/worlds/packs/demo/SECOND.yaml', 'scenarios:\n  - id: SECOND\n    module: src/ux-sim/sim-world/demo/second.ts\n');
        git('add', '.');
        git('commit', '-qm', 'duplicate export');
        const dupCommit = git('rev-parse', 'HEAD');
        let dupErr = '';
        try { currentHashes(repo, dupCommit, 'demo/BY_MODULE', ['src/product.ts']); }
        catch (err) { dupErr = err instanceof Error ? err.message : String(err); }
        check('E1', 'duplicate export refused with scene name', dupErr.includes('demo/BY_MODULE'), true);

        ctx.recorder.event('undo-record-scene-by-module', { failures: failures.length, errors });
        ctx.recorder.event('simkit.metric', { tasks: 7, completed: failures.length === 0 ? 7 : 0, hints: 0, calls });
        return failures.length === 0
          ? { ok: true }
          : simWorldFailure(failures[0]!, failures.join('\n'));
      } finally {
        if (previous === undefined) resetElanousConfigDir();
        else setElanousConfigDir(previous, previousSource);
        if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = previousState;
        if (previousStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = previousStateSource;
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
