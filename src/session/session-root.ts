// The folder of the saved conversations. It stands alone so that the attachment store, which lies beside it, can ask without
// reading the whole conversation store.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { prodInstanceRoot } from '../instance/resolve.js';

export function sessionRoot(): string {
  // Test seam — the store roots at homedir (XDG 거부), so a test that
  // drives the production dispatcher (default `root`) can't isolate via
  // XDG and would otherwise read/write the REAL ~/.elanous/sessions.
  // ELANOUS_SESSION_ROOT lets such a test point the whole store at a temp
  // dir. Prod never sets it, so behavior is unchanged.
  const override = process.env.ELANOUS_SESSION_ROOT?.trim();
  if (override) return override;
  // --config-dir selects the parent TUI universe before it creates a session.
  // The REPL child receives that same root as ELANOUS_STATE_DIR; without this
  // branch the parent writes to ~/.elanous while the child reads elsewhere.
  const configDir = getElanousConfigDirOverride()?.trim();
  if (configDir) return join(configDir, 'sessions');
  // ELANOUS_STATE_DIR — the unified isolated-state knob (sessions +
  // acp-sessions + surface_events + codex-threads under one dir). Lets a
  // process like `elanous telegram-test` keep ALL mutable state separate
  // from the production daemon while still reusing the prod config.
  const stateDir = process.env.ELANOUS_STATE_DIR?.trim();
  if (stateDir) return join(stateDir, 'sessions');
  // ⚠️ 안전망 (2026-07-24) — 격리를 잊은 `bun test` 가 운영 스토어를 만지는 걸 차단.
  // 위 XDG 거부(2026-07-09)가 테스트 2개의 격리를 **조용히 무력화**해 ~1500개 픽스처
  // 세션이 운영 스토어에 쌓인 뒤에야 발견됐다 — #5246(PTY 매니페스트) 과 같은 결함의
  // 세션 판본. skip 이 아니라 **redirect** 인 이유: 세션은 write-only 인 PTY 매니페스트와
  // 달리 read-back 이 있어 skip 하면 의미가 깨진다. 리다이렉트하면 격리를 잊은 테스트도
  // 그대로 통과하되 운영 스토어만 안 건드린다. 명시 `root` 인자를 넘기는 테스트는 애초에
  // 이 함수를 안 탄다. 설계=내부 문서 `PLAN-self-cognition-observability-surgery-2026-07-24` §2
  if (process.env.NODE_ENV === 'test') return testSessionRootFallback();
  // 2026-07-09 — 세션 저장소를 ~/.elanous/ config 디렉토리로 일원화(대표 지시 · XDG 거부 ·
  // ~/.elanous/ 루트 일원화 방침). legacy(~/.local/share/elanous/sessions)는 1회 이관.
  // (object storage 백업은 후속 연구.)
  return join(prodInstanceRoot(), 'sessions');
}

/** 격리를 안 건 테스트 런의 세션 폴백 루트 — 프로세스(pid) 스코프라 같은 런 안에서는
 *  read-back 이 일관된다. 첫 사용 시 1회만 관측을 남겨 "어느 테스트가 규율을 빠뜨렸나"를
 *  추적 가능하게 한다(제1원칙 — 조용한 폴백은 또 다른 침묵이다). */
let testFallbackRoot: string | undefined;
function testSessionRootFallback(): string {
  if (testFallbackRoot) return testFallbackRoot;
  testFallbackRoot = join(tmpdir(), `elanous-test-sessions-${process.pid}`);
  try {
    const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
    debug.log('session.store', 'test-root-redirect', {
      pid: process.pid,
      root: testFallbackRoot,
      why: 'NODE_ENV=test without ELANOUS_SESSION_ROOT/ELANOUS_STATE_DIR',
    });
  } catch { /* 관측 실패가 격리를 막지 않는다 */ }
  return testFallbackRoot;
}
