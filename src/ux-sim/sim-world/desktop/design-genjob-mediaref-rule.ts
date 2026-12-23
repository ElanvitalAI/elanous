import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { runGenJob, type GenPorts, type GenProvider } from '../../../graph-runner/gen-job.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARD_PATH_PREFIX } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-GENJOB-MEDIAREF-RULE',
  title: 'Generated media stays private and is recorded once',
  async run(ctx) {
    const root = join(ctx.universeRoot, `generated-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    execFileSync('git', ['init', '-q', root]);
    const store = createDesignStore({ projectRoot: root });
    store.saveBoard(createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', frames: [{ id: 'frame', title: 'Frame', stepId: null, ...DESIGN_DEVICE_SPECS.desktop, layers: [] }] }));
    const image = join(ctx.universeRoot, `image-${ctx.seed}.png`);
    writeFileSync(image, 'synthetic picture');
    const mediaRef = image;
    const provider: GenProvider = {
      name: 'synthetic', submit: async () => ({ jobId: 'job' }),
      poll: async () => ({ state: 'done', resultId: 'result' }),
      fetch: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }),
      cost: async () => ({ usd: null, credits: null, payer: 'none' }),
    };
    const rows = new Map<string, { provider: string; jobId: string }>();
    const ports: GenPorts = {
      now: () => 0, sleep: async () => {}, store: async () => ({ mediaRef }), log: () => {},
      ledger: { load: key => rows.get(key) ?? null, save: (key, row) => { rows.set(key, row); }, clear: key => { rows.delete(key); } },
    };
    const req = { key: 'job', input: {}, options: {}, providers: [provider], pollMs: 1, timeoutMs: 100, design: { projectRoot: root, boardId: 'board', frameId: 'frame' } };
    const first = await runGenJob(req, ports);
    const second = await runGenJob(req, ports);
    const path = DESIGN_BOARD_PATH_PREFIX + 'board';
    const response = await handleDesignBoards(new Request('data:,'), path, { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' }) });
    const result = await response.json() as { outputReferences?: unknown };
    const actual = {
      outcomes: [first.exit, second.exit], status: response.status, references: result.outputReferences,
      gitStatus: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }),
      tracked: execFileSync('git', ['ls-files', '--', '.elanous/design'], { cwd: root, encoding: 'utf8' }),
      files: existsSync(join(root, '.elanous/design/generated')) ? readdirSync(join(root, '.elanous/design/generated')).filter(name => name.endsWith('.json')).length : 0,
      picture: readFileSync(image, 'utf8'),
      designFiles: readdirSync(join(root, '.elanous/design'), { recursive: true }).filter(name => !['boards', 'generated'].includes(String(name))).map(String).sort(),
    };
    const filesValid = actual.designFiles.length === 3 && actual.designFiles[0] === '.gitignore' && actual.designFiles[1] === 'boards/board.json' && /^generated\/[a-f0-9]{64}\.json$/u.test(actual.designFiles[2] ?? '');
    const { designFiles, ...rest } = actual;
    const expected = { outcomes: ['done', 'done'], status: 200, references: [{ boardId: 'board', frameId: 'frame', mediaRef, provider: 'synthetic' }], gitStatus: '', tracked: '', files: 1, picture: 'synthetic picture' };
    ctx.recorder.event('design.generated-reference', { actual, expected, filesValid });
    return filesValid && JSON.stringify(rest) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `generated reference: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)} with only the board, ignore, and reference files` };
  },
}];
