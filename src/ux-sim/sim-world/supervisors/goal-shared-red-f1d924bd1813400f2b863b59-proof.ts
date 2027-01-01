import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { autofixPr, landAutofixPolicyPath, parseLandAutofixPolicy } from '../../../land-graph/autofix.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-F1D924BD1813400F2B863B59-PROOF',
  title: 'Retained PWA pages are accounted for',
  async run(ctx) {
    const result = spawnSync(process.execPath, [
      'test', 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts',
      '-t', 'retained pages are fully accounted for by menu and foundations',
    ], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.status !== 0 || !output.includes('(pass) PWA screens-out navigation > retained pages are fully accounted for by menu and foundations') || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `retained pages check failed (status ${result.status}): ${output.slice(-3000)}` };
    }
    const list = "const retainedRoutes = ['/', '/space'];\n";
    const world = new GitWorld({
      'src/maturity/feature-maturity.ts': "export const FEATURE_MATURITY = {\n  pwaRoute: {\n    '/': { pwa: 'stable' },\n    '/space': { pwa: 'beta' },\n  },\n  cliRoot: { start: 'stable' },\n};\n",
      'apps/pwa/src/components/shell/sidebar-non-menu-routes.ts': "export const NON_MENU_SIDEBAR_ROUTES: readonly NonMenuRoute[] = [\n  { href: '/space', category: 'beta-direct-link', reason: 'space home.' },\n];\n",
      'src/maturity/feature-maturity.test.ts': list,
      'apps/pwa/src/components/shell/sidebar-nav-items.test.ts': list,
      'apps/pwa/src/lib/route-maturity.test.ts': list,
      'notes/unrelated.txt': 'before\n',
    }, ctx.universeRoot);
    try {
      const head = world.onBranch('feature/page', {
        'apps/pwa/src/app/space/bucket/page.tsx': 'export default function Page() { return null; }\n',
        'notes/unrelated.txt': 'author change remains intact\n',
      }, 'new page and unrelated change', 'main');
      const policy = parseLandAutofixPolicy(readFileSync(landAutofixPolicyPath(), 'utf8'));
      const result = autofixPr({
        repo: world.land, pr: 41554, head, branch: 'feature/page', lockDir: world.lockDir,
        nowMs: Date.now() + 3 * 3_600_000, policy,
        red: [{ step: 'rules-and-ratchets', text: '(fail) PWA screens-out navigation > retained pages are fully accounted for by menu and foundations [1.10ms]' }],
      });
      if (result.result !== 'fixed' || !result.pushed) return { ok: false, diff: `route repair did not complete: ${JSON.stringify(result)}` };
      const fixed = world.remoteHead('feature/page');
      if (world.show(fixed, 'notes/unrelated.txt') !== 'author change remains intact') return { ok: false, diff: 'unrelated PR change was not preserved' };
      if (!world.show(fixed, 'apps/pwa/src/components/shell/sidebar-non-menu-routes.ts').includes("href: '/space/bucket'")) return { ok: false, diff: 'new page was not registered' };
      if (world.show(fixed, 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts') !== "const retainedRoutes = ['/', '/space', '/space/bucket'];") return { ok: false, diff: 'new page was not retained' };
      return { ok: true };
    } finally {
      world.dispose();
    }
  },
}];
