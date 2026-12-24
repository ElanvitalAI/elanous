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
    const failures: string[] = [];
    const check = (row: string, part: string, observed: unknown, wanted: unknown) => {
      if (JSON.stringify(observed) !== JSON.stringify(wanted)) failures.push(`${row} ${part}: expected ${JSON.stringify(wanted)}, observed ${JSON.stringify(observed)}`);
    };
    check('C1', '생성 작업 결과를 디자인 프로젝트 저장소에 mediaRef로 참조', Array.isArray(actual.references) ? actual.references[0] : actual.references, expected.references[0]);
    check('C1', '디자인 프로젝트 저장소의 git 추적 파일', actual.tracked, expected.tracked);
    check('E1', '같은 결과에 대한 참조 생성은 멱등', actual.files, expected.files);
    check('U1', '합성 gen-job done 사건의 결과를 참조 1줄로 기록하고 git 상태를 바꾸지 않음', [actual.files, actual.gitStatus], [expected.files, expected.gitStatus]);
    check('C1', '생성 작업 완료 결과', actual.outcomes, expected.outcomes);
    check('C1', '디자인 프로젝트 응답 상태', actual.status, expected.status);
    check('C1', '생성 작업 결과 파일 내용', actual.picture, expected.picture);
    check('C1', '디자인 프로젝트 파일 구성', filesValid, true);
    const combined = filesValid && JSON.stringify(rest) === JSON.stringify(expected);
    if (!combined && failures.length === 0) failures.push(`C1 생성 작업 결과 전체: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    return combined ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
