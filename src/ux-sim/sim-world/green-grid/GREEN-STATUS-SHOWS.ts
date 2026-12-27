// A real round of the graph writes the plan; a carry book, a judged chunk and stamps lie beside it. A person types `eln green status`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { greenDoorsDir, type GreenStatus } from '../../../kit/grid/green-status.js';
import { runGreenCommand } from '../../../kit/grid/green-command.js';
import type { Branch } from '../../../kit/grid/green-command-types.js';
import type { SimWorldScenario } from '../types.js';
import { type } from './green-cli-hand.js';
import { saw } from './saw.js';

const MIN = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-STATUS-SHOWS', title: 'One command shows what the green command does', async run(ctx) {
  try {
    const root = join(ctx.universeRoot, 'status'), now = Date.parse('2026-12-25T03:00:00Z'), put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
    // As many yellow cells as the real board has.
    const kinds: readonly (readonly [Branch, number])[] = [['find-lines', 5000], ['new-scene', 900], ['landing', 300], ['stale-stamp', 120], ['person', 80]], cells = kinds.flatMap(([branch, n]) => Array.from({ length: n }, (_, i) => ({ cell: `${branch}-${i}`, branch, why: 'x', organ: 'o', parts: 2, proven: branch === 'stale-stamp' ? 1 : 0 })));
    await runGreenCommand({ root, now: () => now - 2 * MIN, state: () => ({ at: now, main: 'm', yellow: cells.length, cells, tookMs: 0, unavailable: [] }), ended: () => [], doors: { dir: greenDoorsDir(root), now: () => now, hosts: () => [], start: () => {}, answer: () => 'gone', store: () => {} }, doorPolicy: { doors: 1, attempts: 1, doorMs: MIN, cells: 5 },
      history: { step: 1, changedAt: 0, outcomes: [], lowered: [], lost: [] }, policy: { sample: 5, share: 0.9, stepMax: 5 }, steps: [{ step: 1, chunks: 1, cells: 5, hqLoad: 70 }], width: 1, taken: { running: [], measuring: [], make: names => ({ cells: names, omitted: [] }) },
      startFacts: branch => ({ stepMax: 5, valuesError: null, ledgerError: null, hourSpent: 25, daySpent: 0, runningCost: 0, nextCost: 0, hourLimit: 25, dayLimit: 300, hqLoad: 0, maxLoad: 70, brainRoom: true, branch, falseAtFloor: false, cause: null }) });
    const book = (batch: string, until: number, over?: string): void => put(join(root, `loop-agents/grid/${batch}.json`), JSON.stringify({ batch, until, begunAt: now - 30 * MIN, chunk: { envelopes: [{ measurement: { locked: [{ cell: 'A' }, { cell: 'B' }] } }, { measurement: { locked: [{ cell: 'C' }] } }] }, ...(over ? { over } : {}) }));
    book('runs', now + 40 * MIN); book('ended', now + 40 * MIN, 'the captain has ended'); book('out-of-time', now - MIN);
    const outcome = (batch: string, stamped: string[], money: number | null): void => put(join(greenDoorsDir(root), `${batch}.json`), JSON.stringify({ outcome: { batch, endedAt: 1, cells: stamped, finished: stamped, proposed: stamped, stamped, false: [], unmeasured: [], money } }));
    outcome('one', ['A', 'B', 'C'], 1.5); outcome('two', ['D'], 0.5); outcome('three', ['E'], null); put(join(greenDoorsDir(root), 'open.json'), '{}');
    put(join(root, 'loop-agents/grid/green-verify.json'), JSON.stringify({ count: 3, doors: [{ kind: 'prove' }, { kind: 'prove' }, { kind: 'read' }], tries: {}, aside: { Q: { promise: 'h', why: 'its scene is red on main', at: 1 } }, outcomes: [], said: 'HQ load limit' }));
    put(join(root, 'loop-agents/grid/green-prepare.json'), JSON.stringify({ count: 1, bundles: [{ id: 'green-prepare-1' }], cells: {}, people: { P: { why: 'x', at: 1, mark: 'm' } }, ready: [{ cell: 'R', at: now - 10 * MIN }, { cell: 'OLD', at: now - 90 * MIN }], stock: 153, needs: { measure: 153 }, cards: {}, idle: { rewrite: 7, repair: 2 }, tests: now - 26 * 60 * MIN, at: now - 2 * MIN, said: 'no cell is left that a body here can prepare' }));
    const goal = (id: string, kind: string) => ({ id, kind, cells: ['G'], promises: {}, at: now }); put(join(root, 'loop-agents/grid/green-hands.json'), JSON.stringify({ count: 4, texts: 2, goals: [goal('h1', 'scene'), goal('h2', 'scene'), goal('h3', 'text')], waiting: [], taken: {}, told: {}, ended: [{ id: 'h0', kind: 'scene', cells: 2, at: now - 60 * MIN, failed: 1, why: 'PRODUCT: x' }, { id: 'old', kind: 'scene', cells: 1, at: now - 3000 * MIN, failed: 1, why: 'old' }], reading: ['T1', 'T2'] }));
    const stamp = (without: string, time: string): string => JSON.stringify({ cell: 'A', row: 'C1', part: 'p', without, time });
    put(join(root, 'nexus/undo-records/records.jsonl'), [stamp('red', '2026-12-25T02:00:00Z'), stamp('red', '2026-12-20T02:00:00Z'), stamp('green', '2026-12-25T02:00:00Z')].join('\n'));
    const turned = (id: string, minutes: number) => ({ at: new Date(now - minutes * MIN).toISOString(), id, by: 'JUDGE-BUTLER', field: 'status', from: 'yellow', to: 'green' }) as never;
    const deps = { stampRoot: join(root, 'nexus'), now: () => now, history: () => [turned('X', 10), turned('Y', 50), turned('Z', 300), turned('OLD', 3000)] }, from = performance.now(), got = await type(root, ['status'], deps);
    assert.equal(got.code, 0); assert.ok(performance.now() - from < 2000, `it took ${Math.round(performance.now() - from)} ms`);
    assert.deepEqual(got.said.split('\n'), [
      '단계 1 · 폭 1 · 까닭: 이 단계에 필요한 5칸 가운데 0칸을 빌려줬습니다', '마지막 바퀴: 2분 전',
      '노랑 6400칸: 사람이 정할 것 80, 착지를 기다림 300, 장면이 없음 900, 아직 안 잼 5000, 도장이 낡음 120', '도는 캡틴: runs 3칸, 30분째, 40분 남음',
      '초록 등급: 모름', '새 초록: 지난 한 시간 2 · 지난 하루 3', '도장: 모두 2 · 지난 하루 1 · 도장이 낡은 칸 120', '초록 한 칸에 든 돈: $0.50 (모두 $2.00, 4칸, 돈을 모르는 묶음 1개)', '장면으로 증명: 서버에서 재는 중 2 · 읽는 중 1 · 옆에 둔 칸 1 (Q: its scene is red on main) · 쉬는 서버 0 · 새로 재지 않는 까닭: 본부가 바빠서 기다립니다', '준비: 지난 한 시간에 끝난 칸 1 · 재기를 기다리는 칸 153 · 준비 중인 묶음 1 · 할 몸이 없는 노랑 9 (글 고치기 7, main 에서 빨강 2) · 세 번 돌아와 사람을 기다리는 칸 1 · 준비할 칸이 없습니다',
      'main 시험을 새로 본 사람이 없음: 마지막은 26시간 전입니다. 그동안 고장 칸(FU-MAIN)은 닫히지 않습니다', `카드 뒤의 몸: 도는 일 3 (장면 2, 글 1) · 지난 하루에 끝난 일 1 · 결과 없이 돌아온 칸 1 (마지막 까닭: PRODUCT: x) · DIRECTOR 가 읽을 새 글 2 (${join(root, 'loop-agents/grid/green-hands/texts')})`, '새 묶음을 막는 것: 한 시간 돈 한도에 닿았습니다',
    ]);
    const json = JSON.parse((await type(root, ['status', '--json'], deps)).said) as GreenStatus; assert.deepEqual([json.yellow, json.branches?.landing, json.money?.each, json.unknown], [6400, 300, 0.5, []]);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the status is not what the files say', diff: saw(error) }; }
} }];
