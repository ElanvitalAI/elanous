// ── bun test 전역 격리 preload (PLAN 1-A 3층 · 계약) ─────────────────────────
//
// 왜: test→운영 스토어 누출이 4번 반복됐다(PTY #5246·세션 #5252·env.TZ·conatus
// #5262). 근본은 `elanousStateRoot()`(src/autopilot/state-paths.ts) 등 resolver 가
// ELANOUS_STATE_DIR 미설정 시 `~/.elanous`(운영)를 반환하고, `bun test` 프로세스에
// 전역 격리 훅이 없어 격리가 **테스트 파일 개개의 자율 규율**에만 의존한 데 있다.
// 개별 스토어마다 인라인 `NODE_ENV==='test'` 리다이렉트(안전망)를 흩뿌리면 새
// 스토어가 가드를 빠뜨릴 때 또 샌다.
//
// 이 preload = **최상단 3층(계약)**: bun test 프로세스 전체에 격리 ELANOUS_STATE_DIR 을
// 강제해, 개별 모듈 규율과 무관하게 일괄 격리한다. 개별 안전망을 대체가 아니라
// **보완**(최종 방어선)한다 — resolver 는 첫 순위로 process.env.ELANOUS_STATE_DIR 을
// 존중하므로(state-paths·session·conatus·pty-manifest 동형), 여기서 세팅하면 전
// 스토어가 그 하위로 일관되게 격리된다.
//
// ⚠️ **미설정일 때만** 강제한다(`??=` 의미). 개별 테스트(elanous-state-dir-isolation·
// instance identity·fleet 등)가 프로세스 시작 후 자기 ELANOUS_STATE_DIR 을 세팅/복원/
// 삭제하는 것을 절대 덮으면 안 된다 — 무회귀의 핵심.
//
// ⚠️ 값은 tmpdir() 하위(`elanous-test-global-<pid>`) — 기존 안전망(session·conatus 의
// `tmpdir()/elanous-test-*-<pid>`)과 동형. `homedir()`+`.elanous` 하드코딩은 격리 게이트
// (scripts/ci-isolation-hardcode-gate.ts) 위반이자 격리의 정반대이므로 금지.
import './birth-env.js';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { GIT_LOCATION_ENV_KEYS } from '../scripts/lib/deterministic-env.js';
import { watchTestMemory } from '../scripts/lib/test-memory.js';
import { removeAtEnd } from './remove-at-end.js';
import { logPreloadEvent } from './preload-debug.js';
import { normRoot, prodInstanceRoot, TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV } from '../src/instance/resolve.js';

// ⛔ ENV-PREFIX-SCRUB (R4 · 10-16) — the runner's Pod identity, the cluster's service env and the harness markers are
// ambient «who/where am I» signals, not test inputs. A name list leaked whenever a new name appeared (gate Pod:
// ELANOUS_POD_NAME → shadow.ts remote-child branch · #28317), so the rule is a prefix. Tests that need one of these set
// it themselves after this preload; nothing in the suite expects them from the parent shell.
// ⛔ TEST-ISOLATION-HOLES (12-03): logging initialises the debug sink (logs dir · identity.json) under whatever state
//   root is current. Logging before ELANOUS_STATE_DIR is isolated wrote into the inherited/operating root, so every
//   preload event is queued here and flushed at the end, after isolation.
// Mission workers can inherit a temp directory inside the operating ledger tree.
// Keep fixtures outside both the operating root and the checkout when possible.
// TESTS-TAKE-THEIR-FOLDERS-WITH-THEM: isolate every bun test process in one `elt-<pid>-<random>` folder under the
// start temp folder (or `/tmp` when the start path is too long for Unix sockets) and remove that exact folder on exit.
const ELT_PREFIX = 'elt-';
const ELT_PATTERN = /^elt-(\d+)-/u;
const ELT_STALE_MS = 3_600_000;
const ELT_MARK_LEN = 3;   // the name is part of every socket path a test makes, so it stays short
/** `elt-<pid>-<mark><6 random letters of mkdtemp>`; a name without a mark is only the random letters. */
const isOwnRun = (name: string, mark: string): boolean => new RegExp(`^elt-\\d+-${mark}[A-Za-z0-9]{6}$`, 'u').test(name);
const ELT_STARTUP_SWEEP_CAP = 20;
const ELT_SOCKET_SAFE_MAX_DIR_LEN = 40;

const isProcessGone = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

/** Which runs share a work folder and see each other's process numbers: the first letters after the process number say it. */
const makerMark = (checkoutDir: string): string => {
  let processes = '';
  try { processes = readlinkSync('/proc/self/ns/pid'); } catch { /* no such view here: every program of this computer sees every other */ }
  return createHash('sha256').update(`${checkoutDir}\0${processes}`).digest('base64').replace(/[^A-Za-z0-9]/gu, '').slice(0, ELT_MARK_LEN);
};

/** A run that was killed cannot take its folder with it. A folder of this same work folder goes with the next run, as soon as the process that made it is gone
 *  (01-01: one body repeated the install test every 8 minutes, and each run left 4 GB until the server was nearly full). Any other goes after an hour, as before. */
const sweepStaleEltFolders = (parentDir: string, mark: string): void => {
  let entries: string[];
  try { entries = readdirSync(parentDir); } catch { return; }
  const myUid = typeof process.getuid === 'function' ? process.getuid() : null;
  const now = Date.now();
  let removed = 0;
  for (const name of entries) {
    if (removed >= ELT_STARTUP_SWEEP_CAP) break;
    const match = ELT_PATTERN.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!isProcessGone(pid)) continue;
    const fullPath = join(parentDir, name);
    try {
      const st = lstatSync(fullPath);
      if (!st.isDirectory()) continue;
      if (myUid !== null && st.uid !== myUid) continue;
      if (!isOwnRun(name, mark) && now - st.mtimeMs <= ELT_STALE_MS) continue;
      // If the folder itself cannot be read (e.g. chmod 000), leave it alone.
      readdirSync(fullPath);
      rmSync(fullPath, { recursive: true, force: true });
      removed++;
    } catch {
      // Unreadable or unremovable folder stays.
    }
  }
};

const startTemp = normRoot(tmpdir());
const prodRoot = prodInstanceRoot();
let realProdRoot = prodRoot;
try { realProdRoot = realpathSync(prodRoot); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
const isInsideProd = (path: string): boolean => path === realProdRoot || path.startsWith(realProdRoot + sep);
const insideProdRoot = isInsideProd(realpathSync(startTemp)) || startTemp === prodRoot || startTemp.startsWith(prodRoot + sep);
const checkout = realpathSync(join(import.meta.dir, '..'));
// POSIX /tmp is outside the checkout, so goal fixtures cannot be mistaken for authored files.
// Keep the checkout fallback on Windows, where /tmp is not a portable location.
const useCheckout = insideProdRoot && process.platform === 'win32' && !isInsideProd(checkout);
if (insideProdRoot && !useCheckout && process.platform === 'win32') {
  throw new Error('No safe temporary directory outside the operating home');
}
const eltParent = useCheckout
  ? (() => {
      const base = join(checkout, '.elanous-test');
      mkdirSync(base, { recursive: true });
      if (isInsideProd(realpathSync(base))) throw new Error('Test temporary directory resolves inside the operating home');
      return base;
    })()
  : (insideProdRoot || (process.platform !== 'win32' && startTemp.length > ELT_SOCKET_SAFE_MAX_DIR_LEN) ? '/tmp' : startTemp);
if (isInsideProd(realpathSync(eltParent))) throw new Error('Test temporary directory resolves inside the operating home');

const eltMark = makerMark(checkout);
sweepStaleEltFolders(eltParent, eltMark);

const testProcessTmp = mkdtempSync(join(eltParent, // a run whose folder somebody wants to look at has no mark: it stays its hour
  `${ELT_PREFIX}${process.pid}-${process.env.KEEP_TEST_TMP === '1' ? '' : eltMark}`));
if (insideProdRoot) {
  // The checkout root package.json sets "type": "module"; shadow it here so extensionless
  // #!/usr/bin/env node test shims using require() behave the same as under /tmp.
  writeFileSync(join(testProcessTmp, 'package.json'), '{}\n');
  const base = eltParent;
  // Keep git discovery inside temp fixtures from walking up into the checkout repository.
  process.env.GIT_CEILING_DIRECTORIES = [process.env.GIT_CEILING_DIRECTORIES, base].filter(Boolean).join(delimiter);
}
process.env.TMPDIR = testProcessTmp;
if (process.env.KEEP_TEST_TMP !== '1') {
  removeAtEnd(testProcessTmp);
}

const pendingEvents: Array<[string, unknown]> = [];
const hqDoorEnv = { ...process.env };

// A test that grows without end takes its host down; the watcher lives outside this process (scripts/lib/test-memory.ts).
// A watcher that cannot measure is said once and the run goes on: one broken tool must not turn every test of a host red.
try { watchTestMemory(process.pid); } catch (error) { console.error('WARNING: nobody watches the memory of this test run (scripts/lib/test-memory.ts): ' + String(error)); }

const SCRUBBED_ENV_PREFIXES = ['ELANOUS_POD_', 'KUBERNETES_', 'ELANOUS_HARNESS_'] as const;
const scrubbedKeys = Object.keys(process.env).filter((key) => SCRUBBED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)));
for (const key of scrubbedKeys) delete process.env[key];
if (scrubbedKeys.length > 0) pendingEvents.push(['env-scrubbed', { keys: scrubbedKeys.sort(), prefixes: SCRUBBED_ENV_PREFIXES }]);
// A test runner inside a production capsule is not itself a production dispatch.
// Tests exercising the dispatch guard must set this marker explicitly after preload.
delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
// A test runner inside a subagent or remote child is not itself a nested subagent.
// Tests exercising the depth guard set ELANOUS_SUBAGENT_DEPTH explicitly after preload.
delete process.env.ELANOUS_SUBAGENT_DEPTH;

const clearedGitKeys = GIT_LOCATION_ENV_KEYS.filter((key) => Object.hasOwn(process.env, key));
for (const key of clearedGitKeys) delete process.env[key];
/** A pre-push hook hands us GIT_DIR. Deleting it here does not reach children: Bun spawns with the env this process started with. */
export const gitLocationWasCleared = clearedGitKeys.length > 0;
if (clearedGitKeys.length > 0) pendingEvents.push(['git-location-env-cleared', { keys: clearedGitKeys }]);

// ⛔⭐⭐⭐ 2026-08-05 인시던트 — **이 그물이 «자격증명»을 안 덮고 있었다.**
//   `saveTokens('openai-codex', …)` 은 «기본으로» 미러를 쓰고, 그 대상은 CODEX_HOME 미설정 시
//   사용자의 «진짜» `~/.codex/auth.json` 이다. 테스트가 그것을 픽스처로 덮어
//   (access_token = {"alg":"none"}…"sig" · refresh_token = "d-r") 공식 codex CLI 와
//   `elanous provider codex usage` 가 «둘 다» 401 로 죽었다.
//   ⇒ 위 4회 반복과 «같은 계급»이고, 다른 점은 잃는 것이 상태가 아니라 «로그인»이라는 것뿐이다.
//   ⚠️ 이 층은 「잊음」을 막는다. 「env 를 명시적으로 지운 테스트」는 못 막으므로
//     `mirrorCodexAuth` 의 큰소리 가드(2층)와 «짝»이다 — 어느 한쪽만으로는 안 닫힌다.
// TEST-ISOLATION-HOLES (12-03): an inherited CODEX_HOME that is the operator's own `~/.codex` is the same leak — isolate it too.
const inheritedCodexHome = process.env.CODEX_HOME?.trim();
if (!inheritedCodexHome || normRoot(inheritedCodexHome) === normRoot(join(homedir(), '.codex'))) {
  const isolatedCodex = join(tmpdir(), `elanous-test-codex-home-${process.pid}`);
  mkdirSync(isolatedCodex, { recursive: true });
  process.env.CODEX_HOME = isolatedCodex;
  removeAtEnd(isolatedCodex);
}

// TEST-ISOLATION-HOLES (12-03): other CLIs' logins (~/.grok · ~/.claude · ~/.gemini) are read from the user home.
// The suite counted the operator's real grok login as signed in (subscription path → real grok spawn/fetch).
// Pin an empty home for THIS process (pid-bound: a child a test spawns with its own HOME is not redirected).
const isolatedUserHome = join(tmpdir(), `elanous-test-user-home-${process.pid}`);
mkdirSync(isolatedUserHome, { recursive: true });
process.env[TEST_USER_HOME_ENV] = isolatedUserHome;
process.env[TEST_USER_HOME_PID_ENV] = String(process.pid);
removeAtEnd(isolatedUserHome);
// src/domains/elanous-data-dir.ts makes this one when a test takes the state folder away.
removeAtEnd(join(tmpdir(), `elanous-test-conatus-${process.pid}`));

delete process.env.ELANOUS_LLM_PROVIDER;
delete process.env.ELANOUS_LLM_MODEL;
delete process.env.ELANOUS_ESCALATE_PROVIDER;
delete process.env.ELANOUS_ESCALATE_MODEL;

// ssh fleet 은 «설정»이다(~/.elanous/ssh-hosts.json) — 시험이 운영자의 실제 fleet 을 읽지 않게
// 없는 경로로 못 박는다. fleet 이 필요한 시험은 `setSshHostsForTesting(TEST_FLEET)` 로 주입한다.
process.env.ELANOUS_SSH_HOSTS_PATH = join(tmpdir(), `elanous-test-ssh-hosts-${process.pid}`, 'absent.json');
delete process.env.ELANOUS_MEDIA_HOST;

// LLM-ACCOUNT-POLICY-YAML: the repo pack (graphs/policies/llm-accounts.yaml) carries the operator's live account policy;
// a test that did not ask for it must not decide credits/rotation from it. Pack tests point these at their own files.
process.env.LLM_ACCOUNT_POLICY_PACK = join(tmpdir(), `elanous-test-llm-pack-${process.pid}`, 'absent.yaml');
delete process.env.LLM_ACCOUNT_POLICY_OVERLAY;

// The OP traffic signal and handed ledger are host files (~/elanous-hq/seat-state/OP/…). A seat-loop test that
// reaches them filters its fixture checklist by the operator's live versions/hold/handed (SEAT-LOOP-HONOR-SIGNAL).
// Point both at nothing (= «no signal installation»); signal tests inject `deps.trafficSignal` or set the env.
process.env.ELANOUS_TRAFFIC_SIGNAL = join(tmpdir(), `elanous-test-traffic-${process.pid}`, 'absent.json');
process.env.ELANOUS_HANDED_CELLS = join(tmpdir(), `elanous-test-traffic-${process.pid}`, 'absent-handed.txt');

// The local subagent ceiling comes from this host's memory, cores and load. On a busy check server it fell to 1, and tests that start
// two or more children went red (12-22: 14 rows of one PR, the same on its base). Every test process sizes itself from one idle host.
process.env.ELANOUS_TEST_SCALE_OUT_HOST = JSON.stringify({ totalRamMb: 16_384, freeRamMb: 16_000, cpus: 4, load1: 0 });

// The GitHub App key is machine-level (~/.elanous/secrets/github-app). A test that reaches it mints a real
// bot token on the network, and that token can end up in a real gh under a temp HOME (10-01 keychain dialogs).
// Point the App config at nothing; App tests pass `configPath` explicitly.
process.env.ELANOUS_GITHUB_APP_CONFIG_PATH = join(tmpdir(), `elanous-test-github-app-${process.pid}`, 'absent.json');

const inheritedHarnessRun = Boolean(process.env.ELANOUS_RUN_ID?.trim());
// ⛔ TEST-ISOLATION-HOLES (12-03): a shell that exported ELANOUS_STATE_DIR=<the operating home> (seat shells do)
//   handed the suite the production store — tests then wrote production auth.json and budget/codex-quota-signal-*.json.
//   An inherited value that IS the operating root (`prodInstanceRoot()` · or the XDG elanous dir) is not isolation;
//   it is replaced like an unset one. Any other inherited root (a test universe) is still honoured.
const inheritedStateDir = process.env.ELANOUS_STATE_DIR?.trim();
const operatingRoots = [prodInstanceRoot(), ...(process.env.XDG_CONFIG_HOME?.trim() ? [normRoot(join(process.env.XDG_CONFIG_HOME.trim(), 'elanous'))] : [])];
const inheritedOperatingRoot = Boolean(inheritedStateDir) && operatingRoots.includes(normRoot(inheritedStateDir!));
if (inheritedOperatingRoot) {
  delete process.env.ELANOUS_STATE_DIR_SOURCE;
  pendingEvents.push(['operating-state-dir-replaced', { inherited: inheritedStateDir }]);
}
if (inheritedHarnessRun || inheritedOperatingRoot || !inheritedStateDir) {

  const isolated = join(tmpdir(), `elanous-test-global-${process.pid}`);
  mkdirSync(isolated, { recursive: true });
  process.env.ELANOUS_STATE_DIR = isolated;
  if (inheritedHarnessRun) {
    delete process.env.ELANOUS_STATE_DIR_SOURCE;
    delete process.env.ELANOUS_RUN_ID;
    // ELANOUS_HARNESS_* is already gone (prefix scrub above).
    delete process.env.ELANOUS_CONTROL_INBOX_DIR;
  }
  // 우리가 생성한 경우에만 프로세스 종료 시 정리 — CI 장기 러너 누적 방지(전역 preload라
  // 영향 넓음). fail-soft: 정리 실패가 테스트를 깨지 않게 try/catch. 하니스 정체성을
  // 물려받은 시험은 부모 상태를 덮어쓰지 않고 새 디렉터리를 정리한다.
  removeAtEnd(isolated);
}

// The door may log or resolve identity, so it must run after the state root is isolated.
const { evaluateHqTestDoor } = await import('../scripts/lib/hq-test-door.js');
const hqDoor = evaluateHqTestDoor({ kind: 'bun-test', argv: process.argv.slice(1), cwd: process.cwd(), env: hqDoorEnv });
if (!hqDoor.allow) {
  process.stderr.write(`${hqDoor.message}\n`);
  process.exit(hqDoor.exitCode);
}
if (hqDoor.reason !== null) {
  process.stderr.write(`[hq-test-door] remote test execution unavailable (${hqDoor.reason}); running locally on headquarters host ${hqDoor.host}\n`);
  pendingEvents.push(['hq-test-door-remote-unavailable', { host: hqDoor.host, reason: hqDoor.reason, candidates: hqDoor.candidates }]);
}

// 실행 루프 관문(dispatchTask · #21964) — `runDevPipeline` 의 기본 관문은 예산·기억 조회를 실제로 돌려
// 한 번에 수 초가 걸린다. 파이프라인 시험 수십 개가 5초 제한에 걸렸다(09-29 · main 에서 7건 · #22005 에서 20건).
// 관문을 재는 시험은 dispatchTask 나 dispatchTaskDeps 를 주입하므로 이 값과 무관하게 돈다. 미설정일 때만.
process.env.ELANOUS_EXECUTION_LOOP_DISPATCH ??= 'off';

for (const [event, data] of pendingEvents) await logPreloadEvent(event, data);
