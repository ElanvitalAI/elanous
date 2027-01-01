import { afterEach, describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkNoShadow, namesShadow, scanTsSource, scanYamlDoc } from './no-shadow-stage';

// Expected strings are literals, independent of the product constants (rule 11).
const GUIDE = '내장 그림자 단계 금지 — 시뮬 월드 엣지 장면으로 증명하고 바로 live (예외 = graphs/policies/no-shadow-stage.yaml 에 이유·만료일)';
const REPO = resolve(import.meta.dir, '../..');
const NOW = new Date('2026-11-29T12:00:00Z');

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'no-shadow-'));
  roots.push(root);
  for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); }
  return root;
}
const LIVE_TRIGGER = 'graph_id: t\nloop:\n  title: a live trigger\n  description: no shadow stage — live from the first tick\n';

describe('NO-SHADOW-STAGE — the real tree', () => {
  test('origin tree passes: every remaining built-in shadow has a live exception with a reason and an expiry', () => {
    const r = checkNoShadow(REPO, NOW);
    expect(r.refused).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe('NO-SHADOW-STAGE — synthetic PRs', () => {
  test('a live trigger with «no shadow» prose passes', () => {
    expect(checkNoShadow(tree({ 'graphs/triggers/t.yaml': LIVE_TRIGGER }), NOW)).toEqual({ ok: true, findings: [], refused: [], stale: [] });
  });

  test('a new graph with `loop.stage: shadow` is refused with the literal guidance', () => {
    const r = checkNoShadow(tree({ 'graphs/ops/new.yaml': 'graph_id: n\nloop:\n  title: new patrol\n  stage: shadow\n' }), NOW);
    expect(r.ok).toBe(false);
    expect(r.refused).toEqual(['graphs/ops/new.yaml · stage-shadow · loop.stage: shadow — needs reason, activate_at (ISO 8601 with timezone), and canary']);
  });

  test('a declared `cutover_after: 2` on a trigger is refused · `cutover_after: 0` passes', () => {
    const two = checkNoShadow(tree({ 'graphs/triggers/t.yaml': `${LIVE_TRIGGER}  cutover_after: 2\n` }), NOW);
    expect(two.refused).toEqual([`graphs/triggers/t.yaml · cutover-after · loop.cutover_after: 2 — ${GUIDE}`]);
    expect(checkNoShadow(tree({ 'graphs/triggers/t.yaml': `${LIVE_TRIGGER}  cutover_after: 0\n` }), NOW).ok).toBe(true);
  });

  test('an agreement promotion gate in a kit policy is refused', () => {
    const r = checkNoShadow(tree({ 'src/kit/k/policy.yaml': 'site:\n  params:\n    mode: jev\n    flipAgreement: 0.9\n' }), NOW);
    expect(r.refused).toEqual([`src/kit/k/policy.yaml · agreement-gate · site.params.flipAgreement — ${GUIDE}`]);
  });

  test('a SHADOW description and a TS `?? \'shadow\'` default are refused · a comment line is not code', () => {
    const r = checkNoShadow(tree({
      'plugins/p/graph/g.yaml': 'graph_id: g\nloop:\n  title: g\n  description: "SHADOW: routes nothing"\n',
      'src/a/mode.ts': "// mode ?? 'shadow' in a comment\nexport const mode = (m?: string) => m ?? 'shadow';\n",
      'src/a/mode.test.ts': "export const t = (m?: string) => m ?? 'shadow';\n",
    }), NOW);
    expect(r.refused).toEqual([
      `plugins/p/graph/g.yaml · shadow-prose · loop.description — ${GUIDE}`,
      `src/a/mode.ts · default-shadow · line 2 — ${GUIDE}`,
    ]);
  });

  test('an exception with a reason and a future expiry allows its file · expired rows are reported · malformed rows are refused · a stale row is reported only', () => {
    const files = {
      'graphs/ops/a.yaml': 'graph_id: a\nloop:\n  title: a\n  stage: shadow\n  reason: test\n  activate_at: "2026-12-13T12:00:00Z"\n  canary: test-canary\n',
      'graphs/ops/b.yaml': 'graph_id: b\nloop:\n  title: b\n  stage: shadow\n  reason: test\n  activate_at: "2026-12-13T12:00:00Z"\n  canary: test-canary\n',
    };
    const ok = checkNoShadow(tree({ ...files, 'graphs/policies/no-shadow-stage.yaml':
      'exceptions:\n  - { path: graphs/ops/a.yaml, reason: 돈 — VM start, expires: 2026-12-13 }\n  - { path: graphs/ops/b.yaml, reason: 발행, expires: 2026-12-13 }\n' }), NOW);
    expect(ok).toEqual({ ok: true, findings: [
      { file: 'graphs/ops/a.yaml', kind: 'stage-shadow', where: 'loop.stage: shadow' },
      { file: 'graphs/ops/b.yaml', kind: 'stage-shadow', where: 'loop.stage: shadow' },
    ], refused: [], stale: [] });
    const bad = checkNoShadow(tree({ ...files, 'graphs/policies/no-shadow-stage.yaml':
      'exceptions:\n  - { path: graphs/ops/a.yaml, reason: 돈, expires: 2026-11-28 }\n  - { path: graphs/ops/b.yaml }\n  - { path: graphs/ops/gone.yaml, reason: 삭제, expires: 2026-12-13 }\n' }), NOW);
    expect(bad.refused).toEqual([
      'exceptions[1] needs path · reason · expires (YYYY-MM-DD)',

    ]);
    expect(bad.stale).toEqual(['graphs/ops/gone.yaml · stale exception (no shadow finding left) — delete the row', 'graphs/ops/a.yaml · exception expired 2026-11-28 (돈) — go live or renew with a reason']);
    const expired = checkNoShadow(tree({ 'graphs/ops/a.yaml': files['graphs/ops/a.yaml'], 'graphs/policies/no-shadow-stage.yaml': 'exceptions:\n  - { path: graphs/ops/a.yaml, reason: rollout, expires: 2026-11-28 }\n' }), NOW);
    expect(expired.ok).toBe(true);
    expect(expired.stale).toEqual(['graphs/ops/a.yaml · exception expired 2026-11-28 (rollout) — go live or renew with a reason']);
    // a stale row alone never refuses (the PR that turned the unit live is not blocked by its own obsolete row)
    const onlyStale = checkNoShadow(tree({ 'graphs/policies/no-shadow-stage.yaml': 'exceptions:\n  - { path: graphs/ops/gone.yaml, reason: 삭제, expires: 2026-12-13 }\n' }), NOW);
    expect([onlyStale.ok, onlyStale.refused, onlyStale.stale.length]).toEqual([true, [], 1]);
  });
});


  test('disabled switches and shadow need complete plans at their exact mapping or exact listed location', () => {
    for (const value of ['live: 0', 'enabled: false', 'share: 0', 'only: none', 'dry_run: true', 'mode: shadow']) {
      const file = 'graphs/policies/new.yaml';
      const check = (text: string, policy = '') => checkNoShadow(tree({ [file]: text, ...(policy ? { 'graphs/policies/no-shadow-stage.yaml': policy } : {}) }), NOW);
      expect(check(`${value}\n`).ok).toBe(false);
      expect(check(`${value}\nreason: rollout\nactivate_at: "2026-12-01T12:00:00Z"\n`).ok).toBe(false);
      expect(check(`${value}\nreason: rollout\nactivate_at: "nonsense"\ncanary: alpha\n`).ok).toBe(false);
      expect(check(`${value}\nreason: rollout\nactivate_at: "2026-12-01T12:00:00Z"\ncanary: alpha\n`).ok).toBe(true);
      expect(check(`${value}\n`, `exceptions:\n  - { path: ${file}, where: "${value}", reason: rollout, activate_at: "2026-12-01T12:00:00Z", canary: alpha, }\n`).ok).toBe(true);
      expect(check(`first: { ${value}, reason: rollout, activate_at: "2026-12-01T12:00:00Z", canary: alpha }\nsecond: { ${value} }\n`).ok).toBe(false);
    }
  });

describe('NO-SHADOW-STAGE — pure scanners', () => {
  test('namesShadow ignores «no shadow»', () => {
    expect(namesShadow('Live from the first tick (no shadow stage)')).toBe(false);
    expect(namesShadow('Mail steward — shadow')).toBe(true);
    expect(namesShadow('shadowed edges')).toBe(false);
  });
  test('scanYamlDoc: nested mode, list values are levels (not a stage)', () => {
    expect(scanYamlDoc({ nodes: [{ input: { mode: 'shadow' } }], levels: { start: 'live', values: ['live', 'shadow', 'off'] } }, 'x.yaml'))
      .toEqual([{ file: 'x.yaml', kind: 'stage-shadow', where: 'nodes[0].input.mode: shadow' }]);
  });
  test('scanTsSource: `||` and `??` fallbacks, one per match', () => {
    expect(scanTsSource("const a = x || 'shadow'; const b = y ?? \"shadow\";\n", 'a.ts'))
      .toEqual([{ file: 'a.ts', kind: 'default-shadow', where: 'line 1' }, { file: 'a.ts', kind: 'default-shadow', where: 'line 1' }]);
  });
});
