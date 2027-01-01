// PREGATE-PUBLIC-IMPORTS — 12-22 #51064 · #51065: a published scene file imported a desktop file the public copy leaves out. The light
// pregate said GREEN, the hand line found it. Real: the light pregate script, git, the import gate over a small tracked repository with
// its own public list. Replaced: the type checker (always passes).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPregateLightScript, pregateUnmeasuredWhy } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const CASES = ['new-import', 'unpublished-target', 'main-has-it', 'main-moved-target', 'types-only', 'type-target-left', 'replacement', 'unreadable', 'gate-removed', 'list-broken'] as const;
export type Case = typeof CASES[number];
const GATE = resolve(import.meta.dir, '../../../../scripts/ci-public-export-import-gate.ts');
const LIST = 'include:\n  - src/**\n  - scripts/**\nexclude:\n  - src/desktop/**\n';
// index.ts ships as its public version
const REPLACE = 'replace:\n  src/index.ts: release/public/index.ts\n';
interface Step { name: string; exit: number; tree?: string; skipped?: string }

export function pregateCase(name: Case, root: string): { failure: string | null; step?: Step; said: string; restored: boolean; main: string } {
  const repo = mkdtempSync(join(root, `public-${name}-`));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (files: Record<string, string>) => { for (const [path, text] of Object.entries(files)) { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); } };
  const commit = (say: string) => { git('add', '-A'); git('commit', '-qm', say); return git('rev-parse', 'HEAD'); };
  const usesDesktop = "import { relay } from './desktop/relay.js';\nexport const shown = relay;\n";
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  put({ 'release/public-export.yaml': LIST, 'src/desktop/relay.ts': 'export const relay = 1;\nexport interface Relay { on: boolean }\n', 'src/kept.ts': 'export const kept = 1;\n',
    'src/uses-kept.ts': "import { kept } from './kept.js';\nexport const used = kept;\n",
    'src/view.ts': name === 'main-has-it' ? usesDesktop : 'export const shown = 0;\n', 'src/view.test.ts': "import { expect, test } from 'bun:test';\ntest('view', () => { expect(1).toBe(1); });\n",
    'scripts/ci-typecheck-changed.ts': 'process.exit(0);\n',
    // the check itself is the repository's own file; here it judges this small repository
    'scripts/ci-public-export-import-gate.ts': `import { runPublicExportImportGate } from ${JSON.stringify(GATE)}; // --new-since\nprocess.exit(await runPublicExportImportGate({ args: process.argv.slice(2), cwd: process.cwd(), log: console.log, error: console.error }));\n` });
  put({ 'release/public-export.yaml': LIST + REPLACE, 'src/index.ts': "import './desktop/relay.js';\n", 'release/public/index.ts': 'export {};\n', 'src/types-user.ts': "import type { Kind } from './kind.js';\nexport const kind: Kind = 'a';\n", 'src/kind.ts': "export type Kind = 'a';\n" });
  commit('base');
  git('checkout', '-qb', 'pr');
  put(name === 'type-target-left' ? { 'release/public-export.yaml': `${LIST}  - src/kind.ts\n${REPLACE}`, 'src/view.ts': 'export const shown = 2;\n' }
    : name === 'replacement' ? { 'release/public/index.ts': "import './desktop/relay.js';\n", 'src/view.ts': 'export const shown = 2;\n' }
    : name === 'unreadable' ? { 'src/view.ts': 'export const shown = 2;\n', 'release/public-export.yaml': `${LIST}${REPLACE}  src/gone.ts: release/public/absent.ts\n` }
    : name === 'new-import' ? { 'src/view.ts': usesDesktop }
    : name === 'unpublished-target' ? { 'release/public-export.yaml': `${LIST}  - src/kept.ts\n${REPLACE}`, 'src/view.ts': 'export const shown = 2;\n' }
      : name === 'types-only' ? { 'src/view.ts': "import type { Relay } from './desktop/relay.js';\nexport const shown: Relay = { on: true };\n" }
        : name === 'main-moved-target' ? { 'src/view.ts': "import { kept } from './kept.js';\nexport const shown = kept;\n" }
          : name === 'gate-removed' ? { 'scripts/ci-public-export-import-gate.ts': 'process.exit(0);\n', 'src/view.ts': usesDesktop }
            : name === 'list-broken' ? { 'release/public-export.yaml': 'include: 3\n', 'src/view.ts': 'export const shown = 2;\n' }
              : { 'src/view.ts': `${usesDesktop}export const more = 1;\n` });
  const head = commit('pr');
  git('checkout', '-q', 'main');
  put(name === 'main-moved-target' ? { 'release/public-export.yaml': `${LIST}  - src/kept.ts\n${REPLACE}`, 'src/uses-kept.ts': 'export const used = 1;\n' } : { 'docs/landed.md': 'landed\n' });
  const main = commit('main moves on');
  git('update-ref', 'refs/remotes/origin/main', main); git('checkout', '-q', '--detach', head);
  let out = '';
  try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { out = String((error as { stdout?: string }).stdout ?? ''); }
  const said = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out)?.[1];
  if (!said) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
  const p = JSON.parse(said) as { failure: string | null; steps: Step[]; failureTail?: string };
  return { failure: p.failure, step: p.steps.find((s) => s.name === 'public-imports'), said: p.failureTail ?? '', restored: git('rev-parse', 'HEAD') === head, main };
}

const NAMED: Partial<Record<Case, string>> = { 'new-import': 'src/view.ts → src/desktop/relay.ts', 'unpublished-target': 'src/uses-kept.ts → src/kept.ts',
  'main-moved-target': 'src/view.ts → src/kept.ts', 'types-only': 'src/view.ts → src/desktop/relay.ts', 'type-target-left': 'src/types-user.ts → src/kind.ts', replacement: 'src/index.ts → src/desktop/relay.ts', 'gate-removed': 'lost its --new-since check', 'list-broken': 'unreadable release/public-export.yaml' };

export function redOf(name: Case, root: string): string | null {
  const r = pregateCase(name, root), named = NAMED[name];
  const ok = r.restored && r.step?.tree === 'main-merge' && !r.step.skipped && (named ? r.failure === 'public-imports' && r.step.exit === 1 && r.said.includes(named) : r.failure === null && r.step.exit === 0);
  // a file that cannot be read is «not measured», never clean
  if (name === 'unreadable') return r.restored && r.failure === 'public-imports' && r.step?.exit === 2 && r.said.includes('release/public/absent.ts') ? null : JSON.stringify(r);
  // a host that could not measure is not this PR's red
  const infra = pregateUnmeasuredWhy([{ name: 'diff-check', exit: 0 }, { name: 'public-imports', exit: 2 }], 'public-imports', undefined, null);
  const own = pregateUnmeasuredWhy([{ name: 'public-imports', exit: 1 }], 'public-imports', undefined, null);
  return ok && infra && own === null ? null : JSON.stringify({ ...r, infra, own });
}

export const simWorldScenarios: readonly SimWorldScenario[] = CASES.map((name) => ({
  id: `PREGATE-PUBLIC-IMPORTS-${name.toUpperCase()}`, title: `The light pregate judges what a PR adds to the public copy's imports: ${name}`,
  async run(ctx) { const red = redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
