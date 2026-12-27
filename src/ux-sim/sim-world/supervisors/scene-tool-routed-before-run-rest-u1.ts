import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, jobRequiredTools, launchKey, parseJobKinds, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { sceneToolInventory } from '../../../kit/host-readiness/index.js';
import { sceneTools } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { runTick, type ButlerPorts, type ButlerView, type DeskJobView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

const pr = 101;
const head = 'a'.repeat(40);
const world = 'graph';
const scene = 'WEAVE-TEMPLATE-MD-OUTPUTS';
const modulePath = 'src/ux-sim/sim-world/graph/weave-template-md-outputs.ts';
const cellId = 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-U1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-U1',
  title: 'A scene job carries its tools before the desk picks a host',
  async run(ctx) {
    const errors: string[] = [];
    const C1 = '합성 이벤트를 실제 진입점에 주입 — SCENE-TOOL-ROUTED-BEFORE-RUN 완료 조건 · No shadow mode';
    const E1 = 'the piece of SCENE-TOOL-ROUTED-BEFORE-RUN already delivered stays as it is when U1 is added';
    const U1 = 'a synthetic input for U1 of SCENE-TOOL-ROUTED-BEFORE-RUN at the real entry point: 합성 이벤트를 실제 진입점에 주입 — SCENE-TOOL-ROUTED-BEFORE-RUN 완료 조건 · No shadow mode';
    const check = (line: string, observed: unknown, expected: unknown) => {
      if (JSON.stringify(observed) !== JSON.stringify(expected)) errors.push(`${line}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const declared = sceneTools(world, scene);
    check(C1, declared, ['typst']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const none = sceneTools('worker', 'RTU-CACHE-LRU');
    check(E1, none, []);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const unread = sceneTools('not-a-world', scene);
    check(U1, unread, null);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const prior = sceneToolInventory().tools.filter(tool => tool === 'typst' || tool === 'pwsh');
    check(E1, prior, ['pwsh', 'typst']);
    if (errors.length) return { ok: false, diff: errors[0]! };

    const cell: CellIn = { id: cellId, title: cellId, status: 'yellow', owner: 'TC', evidence: `#${pr} merged`, doneCriterion: `${scene} sim green` };
    const fact: PrFacts = {
      pr, merged: true, landedHead: head, ledgerHead: head, files: [modulePath], securityFindings: [],
      binding: { declared: [cellId], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: 'fixture', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 },
    };
    const asked: Array<Readonly<Record<string, string>>> = [];
    const memory = fileMemory(join(ctx.universeRoot, 'memory'));
    const ports: ButlerPorts = {
      memory, merged: new Set([pr]),
      readCell: () => cell, freshFacts: () => new Map([[pr, fact]]), sign: () => { throw new Error('must not sign'); },
      post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [],
      cellReviewContext: { repo: process.cwd(), stateRoot: ctx.universeRoot, main: 'HEAD' },
      simSourceAt: (_head, path) => path === modulePath ? 'export const fixture = 1;' : null,
      simSummaries: () => [],
      desk: {
        submit: (_kind, params) => { asked.push({ ...params }); return { key: `job-${asked.length}`, status: 'queued', reused: false, requeued: false, attempt: 1 }; },
        collect: () => [] as DeskJobView[],
      },
    };
    const view: ButlerView = { now: new Date('2026-12-25T00:00:00Z'), version: '0.4.28', build: 'f'.repeat(40), cells: [cell], prFacts: new Map([[pr, fact]]), holds: [], blocks: [], hands: [] };
    await runTick(view, ports);
    const job = asked.find(row => row.scene === scene);
    check(C1, job?.required_tools, 'typst');
    if (errors.length) return { ok: false, diff: errors[0]! };
    check(U1, job?.world, world);
    if (errors.length) return { ok: false, diff: errors[0]! };

    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const store = fileDeskStore(root, () => 1_700_000_000_000);
    const submitted = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: job! }, 1_700_000_000_000).job;
    check(U1, submitted.params.required_tools, 'typst');
    if (errors.length) return { ok: false, diff: errors[0]! };
    check(U1, submitted.key, launchKey(kinds.kinds.get('sim-scene')!, job!));
    if (errors.length) return { ok: false, diff: errors[0]! };
    const tag = ['capability:userns'];
    const withTool: RoomHost = { host: 'host-with-typst', free: 4, roles: ['gate'], tags: tag, toolchain: { typst: true } };
    const without: RoomHost = { host: 'host-without-typst', free: 8, roles: ['gate'], tags: tag, toolchain: { typst: false } };
    const report = dispatchOnce(store, kinds, {
      nowMs: 1_700_000_000_000, runnerHost: 'runner', alive: () => true, kill: () => {}, launch: () => 1,
      room: () => [without, withTool],
    });
    check(C1, report.launched.map(row => row.host), ['host-with-typst']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    check(E1, report.launched.some(row => row.host === 'host-without-typst'), false);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const queuedEarlier = { ...submitted, params: { ...submitted.params } };
    delete queuedEarlier.params.required_tools;
    check(E1, jobRequiredTools(queuedEarlier), ['typst']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const empty = { kind: 'sim-scene', params: { world: 'worker', scene: 'RTU-CACHE-LRU' } };
    check(E1, jobRequiredTools(empty), []);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const broken = { kind: 'sim-scene', params: { world: 'not-a-world', scene } };
    check(U1, [jobRequiredTools(broken), sceneTools('not-a-world', scene)], [[], null]);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const unreadRoot = join(ctx.universeRoot, 'desk-unread');
    mkdirSync(unreadRoot, { recursive: true });
    const unreadStore = fileDeskStore(unreadRoot, () => 1_700_000_000_000);
    const unreadJob = submit(unreadStore, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'not-a-world', scene, pr: '102', head: 'b'.repeat(40) } }, 1_700_000_000_000).job;
    const unreadReport = dispatchOnce(unreadStore, kinds, {
      nowMs: 1_700_000_000_000, runnerHost: 'runner', alive: () => true, kill: () => {}, launch: () => 1, room: () => [withTool],
    });
    check(U1, [unreadReport.launched, unreadReport.waiting?.find(row => row.key === unreadJob.key)?.why], [[], `scene tools unread: not-a-world/${scene}`]);
    if (errors.length) return { ok: false, diff: errors[0]! };
    ctx.recorder.event('scene-tool-routed', { tools: job?.required_tools, host: report.launched[0]?.host });
    return { ok: true };
  },
}];
