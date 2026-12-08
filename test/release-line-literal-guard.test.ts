import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';

/**
 * RELEASE-LINE-SINGLE-SOURCE 규칙 (대표 12-04 17:46 «판을 올리고 나서 다 한 번에 — 분산되어 있으면 놓친다»).
 * 판(release board) 번호는 한 곳(release/current-board.json · `eln release line`)에서만 나온다. 소비자 파일은 그 줄을 읽는다:
 *   YAML/JSON (graphs/ · packs/) = `{board.current}` · `{board.working}` · `{board.next:N}` · `{board.released}` 토큰
 *   코드 (src/ · scripts/)       = `boardVersion()` · `activeBoardVersion()` · `releaseLine()` · `nextReleaseAfter()`
 * 판 번호 리터럴(0.3.x · 0.4.x)이 값으로 들어간 소비자 파일이 생기면 실패한다. 숫자 상한이 아니라 정합성 규칙이다:
 * 값 안에 박힌 판 번호도 같다(공백 없는 경로·id — `fleet-goals-0.4.7` · 12-06 pipeline-check 가 이 틈으로 0.4.7 에 묶였다).
 * 허용 = 아래 표(이유 필수) — 지난 판을 일부러 고정한 것(c)과 역사·시뮬 고정값(b)만. 주석·시험·fixtures 는 보지 않는다.
 */
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BOARD = /^0\.[34]\.\d+$/u;
/** A board inside a whitespace-free value — a path or id (`{seatState}/OP/fleet-goals-0.4.7` · `release/0.4.6`). Prose (with spaces) is history, not a value. */
const EMBEDDED_BOARD = /^\S*(?<![\d.])0\.[34]\.\d+(?![\d.])\S*$/u;
const QUOTED_BOARD = /(['"`])[^\s'"`]*(?<![\d.])0\.[34]\.\d+(?![\d.])[^\s'"`]*\1/u;

/** (b) history / sim fixture · (c) pinned on purpose. Every row says why it is not «the current board». */
const ALLOW: Record<string, string> = {
  // (c) pinned on purpose
  'packs/release-ops/policy.yaml': 'c · the release-line transition table itself (0.3.40 → 0.4.1) — the source nextReleaseAfter reads',
  'graphs/release/plugin.json': 'c · plugin manifest version (the plugin, not a board)',
  'graphs/release/rla/plugin.json': 'c · plugin manifest version (the plugin, not a board)',
  'src/a2a/agent-card.ts': 'c · A2A protocolVersion (an external protocol, not a board)',
  'src/graph-runner/release-pwa-known-issue.ts': 'c · the one-off 0.3.15 PWA waiver, keyed to that run on purpose',
  'src/graph-runner/runner.ts': 'c · the same 0.3.15 PWA waiver guard',
  'src/graph-runner/release-known-issue-waiver.ts': 'c · the same 0.3.15 waiver — its gate-log path',
  'scripts/release-loop/publish-node.ts': 'c · the same 0.3.15 T6 PWA waiver',
  'scripts/release-loop/node-verdict.ts': 'c · the same 0.3.15 waiver verdict',
  'src/release/public-launch-gate.ts': 'c · threshold — clean-Mac runtime evidence is required from 0.4.7 on (a fixed past board, not the current one)',
  // (b) history / sim / eval fixtures
  'src/judge-butler/sim.ts': 'b · sim world fixture board',
  'src/seat-memory/context-memory-upgrade-eval.ts': 'b · eval fixture snapshot',
  'src/release-loop/release-board-replay.ts': 'b · replay universe board (0.3.99 · never a real board)',
  'src/repl/seat-owner-turn-e2e.driver.ts': 'b · e2e driver synthetic board',
  'src/seat-loop/op-behavior-sim.ts': 'b · sim scenario fixture board',
  'src/graph-view/sim-scripts.ts': 'b · sim script fixture title',
  'src/tui/widgets/scenes/fixtures.ts': 'b · TUI scene fixture',
  'src/kit/homeostasis/scenes.ts': 'b · daily-regression scene playbook text (release/0.4.6 push door) — scenario fixture',
  'src/kit/jud-kingdom-day/index.ts': 'b · the sim day view (runSimScene path) — fixture board',
  'scripts/experiments/run-shell-script-trial.ts': 'b · a past experiment stamped with its release',
};
/** Whole directories of sim worlds — their boards are scenario literals (rule 11: expectations independent of the product). */
const ALLOW_DIRS = ['src/ux-sim/'];

function files(dir: string, keep: (p: string) => boolean, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'fixtures' && e.name !== '__tests__') files(p, keep, out); continue; }
    if (keep(p)) out.push(p);
  }
  return out;
}

function yamlHits(path: string): string[] {
  const text = readFileSync(path, 'utf8');
  let docs: unknown[];
  try { docs = path.endsWith('.json') ? [JSON.parse(text)] : parseAllDocuments(text).map((d) => d.toJS()); } catch { return []; }
  const hits: string[] = [];
  const walk = (v: unknown, at: string): void => {
    if (typeof v === 'string') { const t = v.trim(); if (BOARD.test(t) || EMBEDDED_BOARD.test(t)) hits.push(`${at} = ${v}`); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
  };
  docs.forEach((d) => walk(d, ''));
  return hits;
}

function codeHits(path: string): string[] {
  return readFileSync(path, 'utf8').split('\n').flatMap((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return [];
    return QUOTED_BOARD.test(line) ? [`:${i + 1} ${t.slice(0, 120)}`] : [];
  });
}

const allowed = (rel: string): boolean => rel in ALLOW || ALLOW_DIRS.some((d) => rel.startsWith(d));

test('no consumer file carries a literal board version — YAML/JSON policies use {board.*} tokens', () => {
  const bad: string[] = [];
  for (const root of ['graphs', 'packs']) {
    for (const p of files(join(REPO, root), (x) => /\.(ya?ml|json)$/u.test(x) && !/\.test\./u.test(x))) {
      const rel = relative(REPO, p);
      if (allowed(rel)) continue;
      for (const h of yamlHits(p)) bad.push(`${rel}: ${h}`);
    }
  }
  expect(bad, 'a literal board version in a policy — write {board.working} / {board.next:N} / {board.current} (eln release line)').toEqual([]);
});

test('no consumer code carries a literal board version — read boardVersion() / releaseLine()', () => {
  const bad: string[] = [];
  for (const root of ['src', 'scripts']) {
    for (const p of files(join(REPO, root), (x) => /\.(ts|tsx|mjs)$/u.test(x) && !/\.test\.tsx?$/u.test(x))) {
      const rel = relative(REPO, p);
      if (allowed(rel)) continue;
      for (const h of codeHits(p)) bad.push(`${rel}${h}`);
    }
  }
  expect(bad, 'a literal board version in code — read boardVersion() / releaseLine() / nextReleaseAfter()').toEqual([]);
});

test('every allow row still matches a literal (a stale row is removed, not kept)', () => {
  const stale = Object.keys(ALLOW).filter((rel) => {
    const p = join(REPO, rel);
    try { return (/\.(ya?ml|json)$/u.test(rel) ? yamlHits(p) : codeHits(p)).length === 0; } catch { return true; }
  });
  expect(stale).toEqual([]);
});

test('the fleet conductor reads its boards from the line (the 12-04 trigger)', () => {
  const kit = readFileSync(join(REPO, 'src', 'kit', 'fleet-conductor', 'release-line.ts'), 'utf8');
  expect(kit).toContain("from '../../release-loop/release-line.js'");
  expect(kit).toMatch(/return releaseBoards\(lookahead\);/u);
});
