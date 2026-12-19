// DIR-WORLD-UNMEASURED — DIRECTOR(OP 자리)의 WORLD 블록이 «원천 실패 = 미측정» · «낡은 상황 = 경고» · «목표 = 정본 값»을 말하는가.
// 실제 진입점: collectWorldFacts(situationDir) → renderWorldBlock. 가짜는 경계(situation.json 파일)만.
// 수리를 끄면 RED: 읽기 실패 때 상황 줄이 통째로 빠지고(빈칸), 2시간 묵은 상황이 지금처럼 보이고, 목표가 코드 상수 10/10 으로 찍힌다.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectWorldFacts, openBlocksFact, renderWorldBlock, type WorldFacts } from '../../../op-world/op-world.js';
import type { SimWorldScenario } from '../types.js';

const situation = (at: string) => ({
  at, landsPerH: 4, greensPerH: 0, targets: { lands_per_hour: 50, greens_per_hour: 30 },
  slots: 14, readyPrs: 0, idleHands: 7, blockedHands: 0, blockedBy: {}, readyCells: 104, awaitingPregate: 0, judgeWaitMin: null, openIncidents: 3,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DIR-WORLD-UNMEASURED', title: 'WORLD 블록 — 원천 실패는 미측정 · 낡은 상황은 경고 · 목표는 정본',
  async run(ctx) {
    try { return await body(ctx); } catch (e) { return { ok: false, reason: 'DIRECTOR WORLD block honesty', diff: String(e) }; }
  },
}];

async function body(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<{ ok: true }> {
  {
    const root = ctx.universeRoot;
    const now = new Date();
    const facts = (dir: string): WorldFacts => collectWorldFacts({ now, hqRoot: join(root, 'hq'), instanceRoot: join(root, 'inst'), ledgerRoot: join(root, 'ledger'), repoRoot: join(root, 'nogit'), situationDir: dir, withLens: false });

    // ① 원천 실패 — situation.json 없음 → «미측정» 한 줄(빈칸 아님).
    const missing = join(root, 'snap-missing'); mkdirSync(missing, { recursive: true });
    const b1 = renderWorldBlock(facts(missing), now);
    assert.match(b1, /📊 상황: 미측정/u, 'unread situation must say 미측정, not vanish');
    ctx.recorder.event('unread', { unmeasured: true });

    // ② 낡은 상황 — 120분 전 값 → 낡음 경고 ⊕ 목표 50/30 승계.
    const old = join(root, 'snap-old'); mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'situation.json'), JSON.stringify(situation(new Date(now.getTime() - 120 * 60_000).toISOString())));
    const b2 = renderWorldBlock(facts(old), now);
    assert.match(b2, /⚠ 상황 낡음: 120분 전/u, 'a 2h-old situation must carry a stale warning');
    assert.match(b2, /\(target 50\/30\)/u, 'the rate line must use the situation targets, not the code constant');
    assert.doesNotMatch(b2, /target 10\/10/u);
    ctx.recorder.event('stale', { warned: true, target: '50/30' });

    // ③ 신선한 상황 — 경고 없음(오탐 없음).
    const fresh = join(root, 'snap-fresh'); mkdirSync(fresh, { recursive: true });
    writeFileSync(join(fresh, 'situation.json'), JSON.stringify(situation(new Date(now.getTime() - 60_000).toISOString())));
    const b3 = renderWorldBlock(facts(fresh), now);
    assert.doesNotMatch(b3, /상황 낡음|상황: 미측정/u, 'a fresh situation carries no warning');

    // ④ 읽고 실패한 원천(null)은 한 줄로 이름이 불린다 · 읽고 없음('' / [])은 조용하다.
    const f = facts(fresh);
    const b4 = renderWorldBlock({ ...f, waitingMissing: null, openBlocks: '', recipes: [], lens: null }, now);
    assert.match(b4, /⚠ 미측정 원천: waiting-on-missing · world card/u);
    assert.doesNotMatch(b4, /미측정 원천:.*open blocks/u);
    ctx.recorder.event('unmeasured-line', { named: ['waiting-on-missing', 'world card'] });

    // ⑤ r1 must — 상황 문자열은 읽혔는데 메타(시각·목표)를 못 읽음 → 나이 미측정 경고 · 목표에 «정본 목표 미측정» 꼬리표.
    const b5 = renderWorldBlock({ ...f, situationMeta: null }, now);
    assert.match(b5, /⚠ 상황 나이 미측정/u, 'situation read but its clock unread must not pass as current');
    assert.match(b5, /target 10\/10 · 정본 목표 미측정/u, 'a code-default target is labelled, never a fact');
    // 메타를 모르는 옛 호출자(situationMeta 생략)도 기본 목표에 꼬리표.
    const { situationMeta: _drop, ...legacy } = f;
    assert.match(renderWorldBlock(legacy, now), /정본 목표 미측정/u, 'omitted meta is unmeasured too');
    ctx.recorder.event('meta-unread', { warned: true });

    // ⑥ open blocks 사실 — 유효한 0 만 «없음»('') · 누락·null·음수·소수·문자 = 미측정(null) · 양수 = 줄.
    const line = (o: { total?: unknown }) => `open blocks ${String(o.total)}`;
    assert.equal(openBlocksFact({ total: 0 }, line), '', 'a valid zero is «none open»');
    assert.equal(openBlocksFact({ total: 3 }, line), 'open blocks 3');
    for (const bad of [undefined, null, {}, { total: null }, { total: -1 }, { total: 1.5 }, { total: '2' }, { total: Number.NaN }] as Array<{ total?: unknown } | null | undefined>) {
      assert.equal(openBlocksFact(bad, line), null, `unmeasured, not none: ${JSON.stringify(bad)}`);
    }
    ctx.recorder.event('open-blocks-fact', { zero: 'none', negative: 'unmeasured' });
    return { ok: true };
  }
}
