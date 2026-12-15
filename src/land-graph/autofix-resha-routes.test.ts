// LAND-AUTOFIX-RESHA-ROUTES (0.4.5 P0) — the two recurring rules-and-ratchets REDs of 12-04 (#41102 · #41027 re-review
// sha after a main merge · #41554 · #41556 · #41558 · #41616 unregistered PWA page) fixed by the land autofix lane.
// One scene per shape on real temp git repos: refused (RED receipt) → autofixed (one plain push) → landed (next tick).
// Expected values are literals written from the scenario; hashes are computed here with node:crypto, not by the product.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitWorld } from '../kit/smart-merge/fixture.js';
import { addRetainedRoute, autofixPr, landAutofixPolicyPath, pageRoutes, parseLandAutofixPolicy, planAutofix } from './autofix.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';

setDefaultTimeout(120_000); // 출처: #40498 — real git repos on a loaded pregate host take seconds per scenario (smart-merge.test.ts)

const worlds: GitWorld[] = [];
const world = (files: Record<string, string>) => { const w = new GitWorld(files); worlds.push(w); return w; };
afterEach(() => { for (const w of worlds.splice(0)) w.dispose(); });

const LATER = Date.now() + 2 * 3_600_000; // the author has been quiet for two hours
const POLICY = parseLandAutofixPolicy(readFileSync(landAutofixPolicyPath(), 'utf8'));
const hex = (text: string) => createHash('sha256').update(text).digest('hex');

// Raw shapes copied from 12-04 PREGATE-RED receipts (bun prints each failing test again under «N tests failed:»).
const RESHA_TEST = '변경 ↔ 규칙 재검토 — sources 변경은 work-item 조각에 append-only 기록한다 > 바뀐 canonical 은 work-item 조각에서 재검토하고 공유 규칙 파일은 바꾸지 않아도 된다';
const reshaRaw = (fragment: string) => [
  'error: expect(received).toEqual(expected)', '', '- []', '+ [', `+   "${fragment}: .rules/30-harness/testing-gates.md",`, '+ ]', '',
  `(fail) ${RESHA_TEST} [4.99ms]`,
  '(pass) ONE-SHOT-LAUNCHD-AT-RATCHET > checker catches both [0.73ms]', '', '1 tests failed:', `(fail) ${RESHA_TEST} [4.99ms]`,
].join('\n');
const ROUTE_RAW = [
  'error: expect(received).toEqual(expected)',
  '(fail) feature maturity across surfaces > each existing PWA page has exactly one PWA grade [6429.69ms]',
  '(fail) PWA screens-out navigation > retained pages are fully accounted for by menu and foundations [1.10ms]',
  '', '2 tests failed:',
  '(fail) feature maturity across surfaces > each existing PWA page has exactly one PWA grade [6429.69ms]',
  '(fail) PWA screens-out navigation > retained pages are fully accounted for by menu and foundations [1.10ms]',
].join('\n');
const NUMGUARD_41567 = [
  '- Expected  - 1', '+ Received  + 2', '', '+ [', '+   "numeric-bound: expect(rules.length).toBeGreaterThan(0);",', '+ ]',
  '(fail) 게이트 자기검증 — 검사기가 실제로 «문다» > NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다',
  '(pass) ONE-SHOT-LAUNCHD-AT-RATCHET > checker catches both [0.73ms]', '', '1 tests failed:',
  '(fail) 게이트 자기검증 — 검사기가 실제로 «문다» > NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다',
].join('\n');

describe('planAutofix · the two shapes and the summary copy', () => {
  test('resha pairs → resha items · the «N tests failed:» copy of the same test is not a second (unknown) red', () => {
    expect(planAutofix([{ step: 'rules-and-ratchets', text: reshaRaw('.rules/reviews/hand-cc-1%2Fnight.md') }], POLICY))
      .toEqual({ items: [{ kind: 'resha', file: '.rules/reviews/hand-cc-1%2Fnight.md', rule: '.rules/30-harness/testing-gates.md' }], semantic: [] });
  });
  test('a PR with no fragment (placeholder path) is the author\'s first review → semantic', () => {
    const raw = reshaRaw('.rules/reviews/<work-item>.md (set ELANOUS_REVIEW_WORK_ITEM or GITHUB_HEAD_REF)');
    expect(planAutofix([{ step: 'rules-and-ratchets', text: raw }], POLICY).semantic.length).toBe(1);
  });
  test('route tests → one route item', () => {
    expect(planAutofix([{ step: 'rules-and-ratchets', text: ROUTE_RAW }], POLICY)).toEqual({ items: [{ kind: 'route' }], semantic: [] });
  });
  test('NUMGUARD as printed on 12-04 (#41567 · with the summary copy) is mechanical again', () => {
    expect(planAutofix([{ step: 'rules-and-ratchets', text: NUMGUARD_41567 }], POLICY))
      .toEqual({ items: [{ kind: 'numguard', text: 'expect(rules.length).toBeGreaterThan(0);' }], semantic: [] });
  });
  test('route helpers: route groups drop out, dynamic segments refuse, the list stays sorted', () => {
    expect(pageRoutes(['apps/pwa/src/app/space/bucket/page.tsx', 'apps/pwa/src/app/(shell)/space/admin/page.tsx', 'apps/pwa/src/app/space/bucket/View.tsx'], 'apps/pwa/src/app'))
      .toEqual({ routes: ['/space/admin', '/space/bucket'] });
    expect('semantic' in pageRoutes(['apps/pwa/src/app/space/[id]/page.tsx'], 'apps/pwa/src/app')).toBe(true);
    expect(addRetainedRoute("const retainedRoutes = ['/', '/space', '/work'];\n", '/space/bucket')).toBe("const retainedRoutes = ['/', '/space', '/space/bucket', '/work'];\n");
  });
});

// ── Land tick around the autofix: refused → autofixed → landed ────────────────────────────────────────────────────

const ORG = join(mkdtempSync(join(tmpdir(), 'afx-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');

/** Two ticks of the land graph over one PR: tick 1 sees the RED receipt and runs the real autofix lane on the git
 *  world; tick 2 sees the new head with a green same-head receipt and lands it. */
async function refusedFixedLanded(w: GitWorld, n: number, branch: string, red: string): Promise<{ tick1: string[]; newHead: string; landed: number[]; landedHead: string }> {
  const root = mkdtempSync(join(tmpdir(), 'afx-tick-'));
  let pr: PrInfo = { number: n, head: w.remoteHead(branch), base: 'main', draft: false, state: 'OPEN', title: branch, author: 'UX', files: [], headRef: branch, createdAt: '2026-12-04T09:00:00Z' };
  const redHead = pr.head;
  let landedHead = '';
  const receipt = (pn: number, h: string): Receipt | null => pn !== n ? null
    : h === redHead ? { dir: `/r/${n}-red`, head: h, host: 'aws2', focused: [], rawDir: '', focusedExit: 0, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }
    : { dir: `/r/${n}-green`, head: h, host: 'aws2', focused: [`src/f${n}.test.ts`], rawDir: '', focusedExit: 0 };
  const d = (now: string): LandDeps => ({
    now: () => new Date(now), stateRoot: root, mode: 'live', slots: 2, org: { path: ORG },
    listPrs: async () => [pr], prNow: async x => x === n ? pr : null, receipt, olderReceiptHead: () => null,
    focused: () => ({ pass: 3, fail: 0 }), security: () => [], post: () => {}, record: () => {},
    land: async () => { landedHead = pr.head; return { rc: 0, text: '' }; },
    finisher: {
      launchPregate: () => ({ ok: true }), alive: () => false, refresh: () => ({ result: 'error' }),
      autofix: p => {
        const r = autofixPr({ repo: w.land, pr: p.number, head: p.head, branch: p.headRef!, red: [{ step: 'rules-and-ratchets', text: red }], lockDir: w.lockDir, nowMs: LATER, policy: POLICY });
        return r.result === 'fixed' ? { result: 'fixed', newHead: r.newHead } : { result: r.result, why: r.why };
      },
    },
  });
  const t1 = await tickLand(d('2026-12-04T12:00:00Z'));
  const newHead = w.remoteHead(branch);
  pr = { ...pr, head: newHead };
  const t2 = await tickLand(d('2026-12-04T12:20:00Z'));
  return { tick1: t1.decisions.map(x => `${x.action}:${x.cls ?? ''}`), newHead, landed: [...t1.landed, ...t2.landed], landedHead };
}

describe('LAND-AUTOFIX-RESHA-ROUTES · scene ① re-review sha after a main merge', () => {
  const RULE = '---\nid: R-T\nsources:\n  - src/graph-runner/runner.ts\n---\n# testing gates\n';
  const RUNNER = Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
  const FRAG = '.rules/reviews/hand-cc-1%2Fnight.md';

  test('refused (rules RED) → merge main + one re-review line at the merged sha (plain push) → landed', async () => {
    const w = world({ '.rules/30-harness/testing-gates.md': RULE, 'src/graph-runner/runner.ts': RUNNER });
    const prRunner = `${RUNNER}export const emits = true;\n`;
    const reviewed = `- rule: .rules/30-harness/testing-gates.md | sources: src/graph-runner/runner.ts@sha256:${hex(prRunner)} | decision: runner gains loop.emits`;
    const head = w.onBranch('hand-cc-1/night', { 'src/graph-runner/runner.ts': prRunner, [FRAG]: `# night chain\n\n${reviewed}\n` }, 'feat: night chain', 'main');
    const mainHead = w.onMain({ 'src/graph-runner/runner.ts': RUNNER.replace('export const v0 = 0;', 'export const v0 = 100;') });

    const s = await refusedFixedLanded(w, 41102, 'hand-cc-1/night', reshaRaw(FRAG));
    expect(s.tick1).toEqual(['refuse:pregate-red']);
    expect(s.newHead).not.toBe(head);
    w.l(['fetch', '-q', 'origin']);
    expect(w.l(['merge-base', '--is-ancestor', head, s.newHead])).toBe('');      // fast-forward of the PR: never force
    expect(w.l(['merge-base', '--is-ancestor', mainHead, s.newHead])).toBe('');  // main merged in
    const merged = w.show(s.newHead, 'src/graph-runner/runner.ts');
    expect(merged).toBe(`${RUNNER.replace('export const v0 = 0;', 'export const v0 = 100;')}export const emits = true;`);
    const lines = w.show(s.newHead, FRAG).split('\n');
    expect(lines.slice(0, 3)).toEqual(['# night chain', '', reviewed]);           // append-only
    expect(lines[3]).toBe(`- rule: .rules/30-harness/testing-gates.md | sources: src/graph-runner/runner.ts@sha256:${hex(`${merged}\n`)} | decision: ${POLICY.resha.decision}`);
    expect(s.landed).toEqual([41102]);
    expect(s.landedHead).toBe(s.newHead);
  });

  test('the PR changed the source again after its review → semantic · branch untouched', () => {
    const w = world({ '.rules/30-harness/testing-gates.md': RULE, 'src/graph-runner/runner.ts': RUNNER });
    const prRunner = `${RUNNER}export const emits = true;\n`;
    w.onBranch('hand-cc-1/night', { 'src/graph-runner/runner.ts': prRunner, [FRAG]: `- rule: .rules/30-harness/testing-gates.md | sources: src/graph-runner/runner.ts@sha256:${hex(prRunner)} | decision: x\n` }, 'feat', 'main');
    const head = w.onBranch('hand-cc-1/night', { 'src/graph-runner/runner.ts': `${prRunner}export const unreviewed = 1;\n` }, 'more, unreviewed');
    w.onMain({ 'src/graph-runner/runner.ts': RUNNER.replace('export const v0 = 0;', 'export const v0 = 100;') });
    const r = autofixPr({ repo: w.land, pr: 41103, head, branch: 'hand-cc-1/night', red: [{ step: 'rules-and-ratchets', text: reshaRaw(FRAG) }], lockDir: w.lockDir, nowMs: LATER, policy: POLICY });
    expect(r.result).toBe('semantic');
    expect(r.result === 'semantic' && r.why).toContain("the PR's own change on src/graph-runner/runner.ts differs");
    expect(w.remoteHead('hand-cc-1/night')).toBe(head);
  });
});

describe('LAND-AUTOFIX-RESHA-ROUTES · scene ② a new PWA page the route lists do not know', () => {
  const MATURITY = "export const FEATURE_MATURITY = {\n  pwaRoute: {\n    '/': { pwa: 'stable' },\n    '/space': { pwa: 'beta' },\n  },\n  cliRoot: { start: 'stable' },\n};\n";
  const NAV = "export const NON_MENU_SIDEBAR_ROUTES: readonly NonMenuRoute[] = [\n  { href: '/space', category: 'beta-direct-link', reason: 'space home.' },\n];\n";
  const list = (routes: string[]) => `const retainedRoutes = [${routes.map(r => `'${r}'`).join(', ')}];\n`;

  test('refused → merge main (registration-file conflict takes main\'s side) → registered in all four lists → landed', async () => {
    const w = world({
      'src/maturity/feature-maturity.ts': MATURITY, 'apps/pwa/src/components/shell/sidebar-non-menu-routes.ts': NAV,
      'src/maturity/feature-maturity.test.ts': list(['/', '/space']), 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts': list(['/', '/space']),
      'apps/pwa/src/lib/route-maturity.test.ts': list(['/', '/space']),
    });
    // the author's half-registration (wrong order) collides with main's new /work route on the same line
    const head = w.onBranch('feat/ent-bucket-ui', {
      'apps/pwa/src/app/space/bucket/page.tsx': 'export default function Page() { return null; }\n',
      'src/maturity/feature-maturity.test.ts': list(['/space/bucket', '/', '/space']),
    }, 'feat: bucket page', 'main');
    w.onMain({ 'src/maturity/feature-maturity.test.ts': list(['/', '/space', '/work']), 'apps/pwa/src/lib/route-maturity.test.ts': list(['/', '/space', '/work']),
      'apps/pwa/src/components/shell/sidebar-nav-items.test.ts': list(['/', '/space', '/work']) });

    const s = await refusedFixedLanded(w, 41554, 'feat/ent-bucket-ui', ROUTE_RAW);
    expect(s.tick1).toEqual(['refuse:pregate-red']);
    w.l(['fetch', '-q', 'origin']);
    expect(w.l(['merge-base', '--is-ancestor', head, s.newHead])).toBe('');
    expect(w.show(s.newHead, 'src/maturity/feature-maturity.test.ts')).toBe("const retainedRoutes = ['/', '/space', '/space/bucket', '/work'];");
    expect(w.show(s.newHead, 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts')).toBe("const retainedRoutes = ['/', '/space', '/space/bucket', '/work'];");
    expect(w.show(s.newHead, 'apps/pwa/src/lib/route-maturity.test.ts')).toBe("const retainedRoutes = ['/', '/space', '/space/bucket', '/work'];");
    expect(w.show(s.newHead, 'src/maturity/feature-maturity.ts')).toContain("    '/space': { pwa: 'beta' },\n    // #41554 — /space/bucket 새 PWA 화면 (착지 자동 등록 · LAND-AUTOFIX-RESHA-ROUTES)\n    '/space/bucket': { pwa: 'beta' },\n  },");
    expect(w.show(s.newHead, 'apps/pwa/src/components/shell/sidebar-non-menu-routes.ts')).toContain("  { href: '/space/bucket', category: 'beta-direct-link', reason: '#41554 — /space/bucket 새 PWA 화면 (착지 자동 등록 · LAND-AUTOFIX-RESHA-ROUTES)' },\n];");
    expect(s.landed).toEqual([41554]);
    expect(s.landedHead).toBe(s.newHead);
  });

  test('a merge conflict outside the registration files → semantic (the refresh lane owns it) · branch untouched', () => {
    const w = world({ 'src/maturity/feature-maturity.ts': MATURITY, 'apps/pwa/src/components/shell/sidebar-non-menu-routes.ts': NAV, 'src/other.ts': 'export const o = 1;\n' });
    const head = w.onBranch('feat/x', { 'apps/pwa/src/app/space/x/page.tsx': 'export default function P() { return null; }\n', 'src/other.ts': 'export const o = 2;\n' }, 'feat', 'main');
    w.onMain({ 'src/other.ts': 'export const o = 3;\n' });
    const r = autofixPr({ repo: w.land, pr: 41555, head, branch: 'feat/x', red: [{ step: 'rules-and-ratchets', text: ROUTE_RAW }], lockDir: w.lockDir, nowMs: LATER, policy: POLICY });
    expect(r.result).toBe('semantic');
    expect(r.result === 'semantic' && r.why).toContain('merging main conflicts in src/other.ts');
    expect(w.remoteHead('feat/x')).toBe(head);
  });
});
