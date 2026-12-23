// DIR-CROWN-RULES-BOOT — 대표 «OP 지휘자 규칙»(OPS-RULES 끝 절)이 DIRECTOR(OP 자리) 부트 카드에 실려 재기동·압축 뒤에도 회상되는가.
// 실제 진입점: buildSeatBootSystemMessages(cwd=<home>/elanous-hq/seats/OP) — 턴마다 세션 고정 system 프롬프트로 들어가는 카드.
// 가짜는 경계만: 임시 HOME · OPS-RULES.md 파일 · 우편 DB 경로. 수리를 끄면 RED: 카드에 규칙 줄이 없고, 파일이 없어도 경보가 없다.
import { strict as assert } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSeatBootSystemMessages, resetSeatBootCacheForTest, startSeatBootConversation, type SeatBootDeps } from '../../../seat/seat-boot-preamble.js';
import { seatStateRoot } from '../../../seat/seat-identity.js';
import type { SimWorldScenario } from '../types.js';

const RULE = '- 에이전트는 리뷰를 waive 하지 않는다. (대표 12-06 · sim)';
// live ⑦(12-19 07:12): «리뷰 금지 모델?» 에 DIRECTOR 가 GLM 을 못 댔다 — 상시 규칙이 카드에 있어야 한다.
const GLM = '- GLM 은 리뷰·저작에 쓰지 않는다(폴백으로도 쓰지 않는다). (대표 11-01 · 12-09)';
const OPS = ['# OPS-RULES (sim)', '', '## 옛 절', '- 옛 규칙', '', '## OP 지휘자 규칙(12-19 · ELN OP)', '### 금지', RULE, GLM, '', '## 다음 절', '- 다른 규칙', ''].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DIR-CROWN-RULES-BOOT', title: 'DIRECTOR 부트 카드 — OP 지휘자 규칙 회상 · 재기동 뒤 회상 · 실패 경보',
  async run(ctx) {
    try { return body(ctx.universeRoot, (k, v) => ctx.recorder.event(k, v)); }
    catch (e) { return { ok: false, reason: 'DIRECTOR crown-rule recall', diff: String(e) }; }
    finally { resetSeatBootCacheForTest(); }
  },
}];

function body(root: string, event: (k: string, v: Record<string, unknown>) => void): { ok: true } {
  const home = join(root, 'home');
  const env = { HOME: home } as NodeJS.ProcessEnv;
  const cwd = join(home, 'elanous-hq', 'seats', 'OP');
  mkdirSync(cwd, { recursive: true });
  const deps: SeatBootDeps = { home, env, msgPath: join(root, 'msg.db'), seatMemoryRoot: join(root, 'memory'), directivesDbPath: join(root, 'directives.db') };
  const rulesPath = join(seatStateRoot(home), 'OPS', 'OPS-RULES.md');
  mkdirSync(join(rulesPath, '..'), { recursive: true });
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OP'), { recursive: true }); // the seat folder the boot card scans
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'TC'), { recursive: true });
  const card = () => buildSeatBootSystemMessages({ cwd, sessionId: 'sim' }, deps).map(m => String(m.content)).join('\n');

  // ① 부트 — 절 원문이 카드에 · 앞뒤 절은 안 섞임.
  writeFileSync(rulesPath, OPS);
  resetSeatBootCacheForTest();
  const boot = card();
  assert.ok(boot.includes('## OP 지휘자 규칙(12-19'), 'boot card must carry the crown rules header');
  assert.ok(boot.includes(RULE), 'boot card must carry the rule line itself');
  assert.ok(boot.includes(GLM), 'the standing «review-banned model = GLM» rule rides the card');
  assert.ok(!boot.includes('다른 규칙') && !boot.includes('옛 규칙'), 'only the OP 지휘자 규칙 section');
  // 같은 대화(압축 포함 — 카드는 대화 기록이 아니라 세션 고정 system 프롬프트)는 같은 문면.
  assert.equal(card(), boot, 'the same conversation keeps the same card bytes');
  event('boot', { recalled: true });

  // ② 재기동(새 대화) — 다시 만든 카드에도 규칙이 있다.
  startSeatBootConversation({ reason: 'session-new' });
  const again = card();
  assert.ok(again.includes(RULE) && again.includes(GLM), 'a restarted conversation recalls the rules (GLM review ban included)');
  event('restart', { recalled: true });

  // ③ 원천 실패 — 파일 없음 · 절 없음 → 경보(조용히 빠지지 않음).
  rmSync(rulesPath);
  startSeatBootConversation({ reason: 'session-new' });
  assert.match(card(), /«OP 지휘자 규칙» 확인 실패: 파일 없음/u, 'a missing rules file must raise an alarm line');
  writeFileSync(rulesPath, '# OPS-RULES\n\n## 다른 절\n- x\n');
  startSeatBootConversation({ reason: 'session-new' });
  assert.match(card(), /«OP 지휘자 규칙» 확인 실패: 해당 절 없음/u, 'a missing section must raise an alarm line');
  // look-alike heading only → still «절 없음» (no unrelated text recalled as rules · r1 must).
  writeFileSync(rulesPath, '# OPS-RULES\n\n## OP 지휘자 규칙과 무관한 기록\n- 규칙 아님\n');
  startSeatBootConversation({ reason: 'session-new' });
  const lookAlike = card();
  assert.match(lookAlike, /«OP 지휘자 규칙» 확인 실패: 해당 절 없음/u, 'a look-alike heading must not pass as the section');
  assert.ok(!lookAlike.includes('규칙 아님'), 'look-alike text is not recalled');
  // the canonical suffix form and the bare heading both match.
  writeFileSync(rulesPath, '## OP 지휘자 규칙\n' + RULE + '\n');
  startSeatBootConversation({ reason: 'session-new' });
  assert.ok(card().includes(RULE), 'the bare heading is the section');
  // a section over the limit is cut at a line and says so.
  writeFileSync(rulesPath, '## OP 지휘자 규칙\n' + RULE + '\n' + `- ${'가'.repeat(98)}\n`.repeat(200) + '- the last rule\n');
  startSeatBootConversation({ reason: 'session-new' });
  const long = card();
  assert.ok(long.includes(RULE) && !long.includes('- the last rule'), 'the first rules ride the card');
  assert.match(long, /«OP 지휘자 규칙» 잘림: \d+자/u, 'a cut section must say that it is cut');
  event('alarm', { missingFile: true, missingSection: true, cut: true });

  // ④ 다른 자리에는 싣지 않는다.
  const tc = join(home, 'elanous-hq', 'seats', 'TC'); mkdirSync(tc, { recursive: true });
  writeFileSync(rulesPath, OPS);
  startSeatBootConversation({ reason: 'session-new' });
  const other = buildSeatBootSystemMessages({ cwd: tc, sessionId: 'sim-tc' }, deps).map(m => String(m.content)).join('\n');
  assert.ok(!other.includes(RULE), 'another seat does not get the OP crown rules');

  // ⑤ 자리 폴더가 없는 자리(새 이름 DIRECTOR · seat-state/DIRECTOR 없음) — 카드가 통째로 사라지지 않고 규칙을 싣는다.
  const dir = join(home, 'elanous-hq', 'seats', 'DIRECTOR'); mkdirSync(dir, { recursive: true });
  startSeatBootConversation({ reason: 'session-new' });
  const director = buildSeatBootSystemMessages({ cwd: dir, sessionId: 'sim-dir' }, deps).map(m => String(m.content)).join('\n');
  assert.ok(director.includes('자리 부트 카드'), 'a seat without a seat-state folder still gets its boot card');
  assert.ok(director.includes(RULE), 'the DIRECTOR seat recalls the crown rules');
  event('no-seat-folder', { card: true, recalled: true });
  return { ok: true };
}
