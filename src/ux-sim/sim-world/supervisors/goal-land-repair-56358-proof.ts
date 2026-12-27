import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { githubReadInstallation } from '../../../auth/github-app-token.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The receipt cases are synthetic; they exercise the landing decision, not a live pregate.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56358-PROOF',
  title: 'Delayed read grants and same-head landing admission',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'repair-56358');
    mkdirSync(root, { recursive: true });
    const configPath = join(root, 'app.json');
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(configPath, JSON.stringify({ id: 1, installation_id: 2, pem }));
    let now = Date.parse('2026-12-26T12:00:00Z');
    let body: unknown;
    const fetch = (_url: string, _jwt: string, request?: unknown) => {
      body = request;
      now = Date.parse('2026-12-26T12:00:01Z');
      return { token: 'ghs_fixture', expires_at: '2026-12-26T13:00:01.000Z', permissions: { contents: 'read', metadata: 'read' }, repository_selection: 'selected', repositories: [{ name: 'repo' }] };
    };
    const valid = githubReadInstallation('repo', { configPath, now: () => now, fetch });
    if (valid?.token !== 'ghs_fixture' || valid.expires_at !== '2026-12-26T13:00:01.000Z' ||
        JSON.stringify(body) !== JSON.stringify({ repositories: ['repo'], permissions: { contents: 'read' } })) {
      return simWorldFailure('delayed valid read grant rejected', JSON.stringify({ valid, body }));
    }
    const longer = githubReadInstallation('repo', { configPath, now: () => now, fetch: (url, jwt, request) => ({ ...fetch(url, jwt, request), expires_at: '2026-12-26T13:00:01.001Z' }) });
    const all = githubReadInstallation('repo', { configPath, now: () => now, fetch: (url, jwt, request) => ({ ...fetch(url, jwt, request), repository_selection: 'all' }) });
    if (longer !== null || all !== null) return simWorldFailure('unsafe read grant accepted', JSON.stringify({ longer, all }));

    const head = 'b'.repeat(40);
    const old = 'eb94e7301f1fab2c604bfa36d54da064a33767e9';
    const pr: PrInfo = { number: 56358, head, title: 'repair read grant expiry', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/auth/github-app-token.ts'] };
    const green: Receipt = { head, dir: root, rawDir: root, host: 'fixture', focused: ['src/auth/github-app-token.test.ts'] };
    const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; older: string | null; fail: number; action: string; cls?: string }> = [
      { name: 'green', receipt: green, older: null, fail: 0, action: 'land' },
      { name: 'missing', receipt: null, older: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: old, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: green, older: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T12:00:00Z'), stateRoot: join(root, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 56358 && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.older, focused: () => ({ pass: row.fail ? 0 : 1, fail: row.fail }), security: () => [],
        terra: () => ({ verdict: 'PASS', securityFindings: [] }),
        land: async () => { throw new Error('dry tick attempted landing'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions[0];
      if (tick.error || decision?.action !== row.action || decision?.cls !== row.cls) {
        return simWorldFailure(`unexpected ${row.name} landing decision`, JSON.stringify({ decision, error: tick.error }));
      }
      ctx.recorder.event('land.repair.56358.admission', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
