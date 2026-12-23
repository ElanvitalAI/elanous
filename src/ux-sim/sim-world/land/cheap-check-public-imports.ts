// SYSTEM-CHECK-READS-PUBLIC-COPY — 12-23 #51065: the hand line was RED (a published scene imported a desktop file the public copy leaves out)
// and the landing system's own check said GREEN. Real: the cheap-check program, git, the import gate over a small repository with its own list.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import type { PregateRatchet } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GATE = resolve(import.meta.dir, '../../../../scripts/ci-public-export-import-gate.ts'), PATH = 'scripts/ci-public-export-import-gate.ts';
const LIST = 'include:\n  - src/**\n  - scripts/**\nexclude:\n  - src/desktop/**\n';
const USES = "import { relay } from './desktop/relay.js';\nexport const shown = relay;\n";
const HIT = 'public-import static src/view.ts → src/desktop/relay.ts';
/** What the check says of a PR. `main` = files main has too · 'unmeasured' = it answered nothing, so the PR is measured again elsewhere. */
function judge(root: string, pr: Record<string, string>, main: Record<string, string> = {}): string[] | 'unmeasured' {
  const repo = mkdtempSync(join(root, 'public-copy-'));
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
    git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
  const base = commit({ 'release/public-export.yaml': LIST, 'src/desktop/relay.ts': 'export const relay = 1;\n', 'src/view.ts': 'export const shown = 0;\n',
    'rule.test.ts': "import { test } from 'bun:test';\ntest('rule', () => {});\n", 'scripts/ci-isolation-hardcode-gate.ts': "console.log('[isolation-gate] PASS');",
    [PATH]: `import { runPublicExportImportGate } from ${JSON.stringify(GATE)}; // --new-since\nprocess.exit(await runPublicExportImportGate({ args: process.argv.slice(2), cwd: process.cwd(), log: console.log, error: console.error }));\n`, ...main });
  git('update-ref', 'refs/remotes/origin/main', base);
  const head = commit(pr); git('checkout', '-q', '--detach', head);
  const policy: PregateRatchet = { tests: ['rule.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60 }; // source: this scene's one small test
  const r = spawnSync('bun', ['-e', cheapScript({ head, main: base }, policy)], { cwd: repo, encoding: 'utf8' });
  return r.stdout.trim() ? (JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { failures: string[] }).failures : 'unmeasured';
}
export function publicCopyRed(root: string): string | null {
  const seen = {
    newImport: judge(root, { 'src/view.ts': USES }),
    allowedImport: judge(root, { 'src/kept.ts': 'export const kept = 1;\n', 'src/view.ts': "import { kept } from './kept.js';\nexport const shown = kept;\n" }),
    mainHasIt: judge(root, { 'src/view.ts': `${USES}export const more = 1;\n` }, { 'src/view.ts': USES }),
    gateRemoved: judge(root, { [PATH]: 'process.exit(0);\n', 'src/view.ts': USES }),
    mainHasNoGate: judge(root, { 'src/view.ts': USES }, { [PATH]: 'process.exit(0);\n' }),
    unreadable: judge(root, { 'src/view.ts': 'export const shown = 2;\n' }, { [PATH]: "console.error('--new-since: not measured');\nprocess.exit(2);\n" }),
  };
  const want = { newImport: [HIT], allowedImport: [], mainHasIt: [], gateRemoved: [`${PATH} lost its --new-since check`], mainHasNoGate: [], unreadable: 'unmeasured' };
  return JSON.stringify(seen) === JSON.stringify(want) ? null : JSON.stringify(seen);
}
/** One file main cannot parse: another PR still gets its answer, and the PR that brings such a file is RED. */
export function brokenFileRed(root: string): string | null {
  const BROKEN = 'const twice = 1;\nconst twice = 2;\n';
  const seen = { mainHasOne: judge(root, { 'src/view.ts': USES }, { 'src/broken.ts': BROKEN }), mainHasOneCleanPr: judge(root, { 'src/view.ts': 'export const shown = 2;\n' }, { 'src/broken.ts': BROKEN }),
    prBringsOne: judge(root, { 'src/broken.ts': BROKEN }), prMendsIt: judge(root, { 'src/broken.ts': 'const twice = 1;\n', 'src/view.ts': USES }, { 'src/broken.ts': BROKEN }) };
  const want = { mainHasOne: [HIT], mainHasOneCleanPr: [], prBringsOne: ['src/broken.ts does not parse'], prMendsIt: [HIT] };
  return JSON.stringify(seen) === JSON.stringify(want) ? null : JSON.stringify(seen);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SYSTEM-CHECK-READS-PUBLIC-COPY', title: "The landing system's own check stops a PR that breaks the public copy, and only for what the PR adds",
  async run(ctx) { const red = publicCopyRed(ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}, {
  id: 'ONE-BROKEN-FILE-STOPS-NO-CHECK', title: 'A file main cannot parse leaves no other PR without an answer, and the PR that brings one is RED',
  async run(ctx) { const red = brokenFileRed(ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}];
