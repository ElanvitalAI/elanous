// E4-SCENE-DESKTOP-DEPS (12-17): a scene that declares `packages:` on its pack row gets exactly those packages installed on the
// remote isolated checkout (scripts off · no Electron binary) — read from the DISPATCHED COMMIT's tree, not the installed one ·
// an undeclared scene gets nothing extra · a broken declaration fails the E4 run with its reason (not a silent «none», not an
// infra requeue) · an install failure is the INFRA stage. Live failure it closes: DESKTOP-WIN-SIGNED-HOST-FIX e4 rc 1 ×29
// «Cannot find module 'app-builder-lib'» (12-16~12-17). Real git trees throughout; only the ssh transport is synthetic.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { DEFAULT_SIM_POLICY } from '../../../kit/requirement-judge/sim-evidence.js';
import { runNamedScene } from '../../../kit/requirement-judge/sim-run.js';
import { dispatchEvidenceRun, EVIDENCE_RECEIPT_MARKER, type EvidenceRunRequest } from '../../../release-loop/checklist-evidence-run.js';
import { resolveGateRemoteSettings, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { scenePackagesAtCommit, withScenePackages, type GitRead } from '../scene-packages.js';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenario } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}
const gitRead = (cwd: string): GitRead => (args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout ?? '' }; };
const write = (root: string, path: string, text: string) => { mkdirSync(resolve(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };

const INSTALL_MARK = 'bun-install-scene-package';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'E4-SCENE-DESKTOP-DEPS',
  title: 'E4 remote run installs what a scene declares at the dispatched commit — none for others, refusal on a broken declaration',
  async run(ctx) {
    // ① this checkout's own commit: the Windows signed-host scene declares apps/desktop (and the dir holds a package.json there).
    const own = scenePackagesAtCommit(gitRead(REPO_ROOT), git(REPO_ROOT, 'rev-parse', 'HEAD'), 'desktop/DESKTOP-WIN-SIGNED-HOST-FIX');
    const loaded = loadSimWorldPack('desktop', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find((r) => r.id === 'DESKTOP-WIN-SIGNED-HOST-FIX'); // the tree as checked out
    if (loaded?.packages?.join() !== 'apps/desktop') return { ok: false, diff: `DESKTOP-WIN-SIGNED-HOST-FIX pack row declares ${JSON.stringify(loaded?.packages)} — expected ["apps/desktop"]` };
    if (!('packages' in own) || own.packages.join() !== 'apps/desktop') return { ok: false, diff: `DESKTOP-WIN-SIGNED-HOST-FIX at HEAD: ${JSON.stringify(own)} — expected packages ["apps/desktop"]` };

    // A world `w` that exists ONLY in these trees (never in the installed one): main has PLAIN; the PR head adds NEEDS-PKG (declares
    // apps/desktop) and TYPO (declares apps/deskotp — no package.json there).
    const origin = join(ctx.universeRoot, 'origin');
    const hq = join(ctx.universeRoot, 'hq');
    mkdirSync(origin, { recursive: true });
    git(origin, 'init', '-q', '-b', 'main');
    write(origin, 'apps/desktop/package.json', '{"name":"d"}\n');
    write(origin, 'apps/pwa/package.json', '{"name":"p"}\n');
    write(origin, 'src/ux-sim/sim-world/w/a.ts', "import { join } from 'node:path';\n"); // no page
    write(origin, 'src/ux-sim/sim-world/w/page.ts', "import { draw } from './draw.js';\n"); // a page, through its helper
    write(origin, 'src/ux-sim/sim-world/w/draw.ts', "import { ChatInput } from '../../../../apps/pwa/src/ChatInput.js';\n");
    write(origin, 'src/ux-sim/worlds/packs/w/a.yaml', 'schema: 1\nworld: w\nscenarios:\n  - id: PLAIN\n    module: src/ux-sim/sim-world/w/a.ts\n');
    git(origin, 'add', '.'); git(origin, 'commit', '-q', '-m', 'main');
    git(origin, 'checkout', '-q', '-b', 'pr');
    write(origin, 'src/ux-sim/worlds/packs/w/a.yaml', 'schema: 1\nworld: w\nscenarios:\n  - id: PLAIN\n    module: src/ux-sim/sim-world/w/a.ts\n'
      + '  - id: NEEDS-PKG\n    module: src/ux-sim/sim-world/w/b.ts\n    packages: [apps/desktop]\n  - id: TYPO\n    module: src/ux-sim/sim-world/w/c.ts\n    packages: [apps/deskotp]\n  - id: PAGE\n    module: src/ux-sim/sim-world/w/page.ts\n');
    git(origin, 'add', '.'); git(origin, 'commit', '-q', '-m', 'pr head');
    const head = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'update-ref', 'refs/pull/7/head', head);
    git(origin, 'checkout', '-q', 'main');
    git(origin, 'branch', '-q', '-D', 'pr'); // the head lives only under refs/pull/7/head (a bare clone does not copy it)
    git(ctx.universeRoot, 'clone', '-q', '--bare', origin, hq); // main only — the PR head arrives by fetch
    git(hq, 'fetch', '-q', 'origin', 'refs/pull/7/head:refs/elanous/e4/7');
    const hqWithHead = hq;

    // ② e4 dispatch, default declaration path (git at the dispatched commit · no resolver stub): three rows.
    const request = (scene: string): EvidenceRunRequest => ({ runId: 'r1', cellId: 'C1', version: '0.0.0', host: 'sim-host', ledgerHost: 'hq', commit: head, argv: ['eln', 'sim', 'run', `w/${scene}`] });
    const dispatch = (scene: string, installFails = false) => {
      const scripts: string[] = [];
      const runner: GateRemoteRunner = {
        local(cmd, args) {
          if (cmd === 'git' && (args[0] === 'cat-file' || args[0] === 'push')) return { rc: 0, stdout: 'commit\n', stderr: '' };
          if (cmd === 'git' && args[0] === 'rev-parse') return { rc: 0, stdout: `${head}\n`, stderr: '' };
          return { rc: 1, stdout: '', stderr: '' };
        },
        ssh(_host, script) {
          scripts.push(script);
          if (installFails && script.includes(INSTALL_MARK)) return { rc: 97, stdout: '', stderr: `__GATE_REMOTE_INFRA=${INSTALL_MARK}\n` };
          const receipt = { ...request(scene), selfReportedHost: 'sim-host', command: `eln sim run w/${scene}`, rc: 0, durationMs: 0, at: '2026-12-17T00:00:00Z' };
          return { rc: 0, stdout: `${EVIDENCE_RECEIPT_MARKER}${JSON.stringify(receipt)}\n`, stderr: '\n__GATE_REMOTE_RC=0\n' };
        },
      };
      try { return { outcome: dispatchEvidenceRun(request(scene), hqWithHead, { settings: resolveGateRemoteSettings(undefined), runner }), script: scripts[0] ?? '', thrown: null as string | null, sshCalls: scripts.length }; }
      catch (e) { return { outcome: null, script: '', thrown: (e as Error).message, sshCalls: scripts.length }; }
    };
    const needs = dispatch('NEEDS-PKG');
    const line = needs.script.split('\n').find((l) => l.includes(INSTALL_MARK)) ?? '';
    if (needs.outcome?.kind !== 'ran' || !line.includes("cd 'apps/desktop'") || !line.includes('--ignore-scripts'))
      return { ok: false, diff: `declared at head: outcome ${needs.outcome?.kind ?? needs.thrown} · install line ${JSON.stringify(line)}` };
    const plain = dispatch('PLAIN');
    if (plain.outcome?.kind !== 'ran' || plain.script.includes(INSTALL_MARK)) return { ok: false, diff: `undeclared scene: ${plain.outcome?.kind ?? plain.thrown} · install line present=${plain.script.includes(INSTALL_MARK)}` };
    // 12-30: 9 cells whose scenes draw a page of the app without saying so were sent out 29 times in four hours and measured nothing.
    const page = dispatch('PAGE'), pageLine = page.script.split('\n').find((l) => l.includes(INSTALL_MARK)) ?? '';
    if (page.outcome?.kind !== 'ran' || !pageLine.includes("cd 'apps/pwa'")) return { ok: false, diff: `scene that draws a page: ${page.outcome?.kind ?? page.thrown} · install line ${JSON.stringify(pageLine)}` };
    const typo = dispatch('TYPO');
    if (typo.outcome !== null || typo.sshCalls !== 0 || !typo.thrown?.includes('장면 패키지 선언 오류') || !typo.thrown.includes('apps/deskotp/package.json'))
      return { ok: false, diff: `broken declaration: outcome ${JSON.stringify(typo.outcome)} · ssh ${typo.sshCalls} · ${typo.thrown} — expected a refusal naming apps/deskotp before any host` };
    const ghost = dispatch('NO-SUCH-SCENE');
    if (ghost.outcome !== null || ghost.sshCalls !== 0 || !ghost.thrown?.includes('no pack shard or scene'))
      return { ok: false, diff: `unknown ref: ${JSON.stringify(ghost.outcome)} · ${ghost.thrown} — expected a refusal, not a silent «no packages»` };
    const broken = dispatch('NEEDS-PKG', true);
    if (broken.outcome?.kind !== 'unreachable' || !broken.outcome.reason.includes(INSTALL_MARK))
      return { ok: false, diff: `install failure read ${JSON.stringify(broken.outcome ?? broken.thrown)} — expected an infra (unreachable) host` };

    // ③ sim-scene: the declaration is read after runNamedScene's fetchHead (a PR head the HQ repo did not have yet).
    const hq2 = join(ctx.universeRoot, 'hq2');
    git(ctx.universeRoot, 'clone', '-q', '--bare', '--no-local', origin, hq2); // objects by transfer: the PR head is really absent
    let fetched = 0;
    let seen: readonly string[] | null = null;
    const res = runNamedScene({
      policy: { ...DEFAULT_SIM_POLICY, minSeeds: 1 }, git: gitAt(hq2), buildSha: head, runRoot: join(ctx.universeRoot, '.elanous-test'), exists: () => false,
      fetchHead: (n) => { fetched++; git(hq2, 'fetch', '-q', 'origin', `refs/pull/${n}/head:refs/elanous/e4/${n}`); },
      run: withScenePackages(gitRead(hq2), head, 'w/NEEDS-PKG', (_argv, packages) => { seen = packages; return { rc: 0, out: '' }; }, (why) => ({ rc: 1, out: why })),
    }, 'w', 'NEEDS-PKG', 7, head);
    if (res.rc !== 0 || fetched !== 1 || (seen as readonly string[] | null)?.join() !== 'apps/desktop')
      return { ok: false, diff: `sim-scene after fetchHead: rc ${res.rc} · fetched ${fetched} · packages ${JSON.stringify(seen)} · ${res.out}` };

    // ④ the generated line, run by sh with a fake bun: package dir · scripts off · no Electron binary; a failing install exits 97 + INFRA.
    const bin = join(ctx.universeRoot, 'bin'); const w = join(ctx.universeRoot, 'w'); const tree = join(ctx.universeRoot, 'tree');
    mkdirSync(bin); mkdirSync(w); mkdirSync(join(tree, 'apps/desktop'), { recursive: true });
    const log = join(ctx.universeRoot, 'bun.log');
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\necho "cwd=$(basename "$(pwd)") args=$* skip=$ELECTRON_SKIP_BINARY_DOWNLOAD" >> '${log}'\n[ -f '${join(ctx.universeRoot, 'fail')}' ] && exit 1\nmkdir -p node_modules; exit 0\n`);
    chmodSync(join(bin, 'bun'), 0o755);
    const runLine = () => spawnSync('sh', ['-c', `W='${w}'; infra() { echo "__GATE_REMOTE_INFRA=$1" >&2; exit 97; }\n${line}\necho ok`], { cwd: tree, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const okRun = runLine();
    const logged = existsSync(log) ? readFileSync(log, 'utf8') : '';
    if (okRun.status !== 0 || !logged.includes('cwd=desktop args=install --ignore-scripts skip=1') || !existsSync(resolve(tree, 'apps/desktop/node_modules')))
      return { ok: false, diff: `install line run: rc ${okRun.status} · bun saw ${JSON.stringify(logged)}` };
    writeFileSync(join(ctx.universeRoot, 'fail'), '');
    const badRun = runLine();
    if (badRun.status !== 97 || !badRun.stderr.includes(`__GATE_REMOTE_INFRA=${INSTALL_MARK}`))
      return { ok: false, diff: `failing install: rc ${badRun.status} · stderr ${JSON.stringify(badRun.stderr)}` };
    ctx.recorder.event('e4-scene-package-deps', { declared: 'apps/desktop', plainExtra: false, typoRefused: true, afterFetch: true });
    return { ok: true };
  },
}];
