// PREGATE-RUNTIME-DRIFT-P0 — the scene. A real git repo whose main holds seat-state/RES/tools/{pregate.py,promise-check.py}
// and a runtime tools folder (the hand copy) — the real drift check (src/kit/pregate-runtime/drift.ts · gitMainReader) reads both.
// C1 runtime = main → ok. E1 runtime is an old copy (12-18: 143KB vs 170KB) → drift · not ok. E2 a same-size edit (one byte
// flipped) → drift (a size/mtime check would miss it). E3 a tools file absent at runtime → runtime-missing. F1 main unreadable
// (ref absent) → unmeasured · never ok. F2 an empty runtime file → drift. The report line names each file and state.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitMainReader, originMainSha, pregateRuntimeDrift, RUNTIME_TOOLS_REPO_DIR } from '../../../kit/pregate-runtime/drift.js';
import type { SimWorldScenario } from '../types.js';

const FILES = ['pregate.py', 'promise-check.py'];
const MAIN = { 'pregate.py': `# pregate main\nCORE_PROOF = True\nCUSTOMER_NAMES_FAIL_CLOSED = True\n${'x = 1\n'.repeat(200)}`, 'promise-check.py': '# promise-check main\n' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-RUNTIME-DRIFT-P0',
  title: 'the running pregate copy is compared to main by content: same → ok · old / same-size edit / missing / empty → alarm · unreadable main → unmeasured',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(join(repo, RUNTIME_TOOLS_REPO_DIR), { recursive: true });
    const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README'), 'old main without tools\n');
    git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'old');
    const oldSha = git('rev-parse', 'HEAD').stdout.trim();
    for (const [name, text] of Object.entries(MAIN)) writeFileSync(join(repo, RUNTIME_TOOLS_REPO_DIR, name), text);
    git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'tools');
    const runtime = (name: string, files: Record<string, string>) => {
      const dir = join(ctx.universeRoot, name); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
      for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
      return dir;
    };
    const flip = MAIN['pregate.py'].replace('CORE_PROOF = True', 'CORE_PROOF = Fals');
    const check = (dir: string, ref = 'main') => pregateRuntimeDrift({ runtimeDir: dir, files: FILES, readMain: gitMainReader(repo, ref) });
    const seen = {
      same: check(runtime('same', MAIN)),
      old: check(runtime('old', { ...MAIN, 'pregate.py': '# pregate 12-17 hand copy\nCORE_PROOF = False\n' })),
      sameSize: check(runtime('same-size', { ...MAIN, 'pregate.py': flip })),
      missing: check(runtime('missing', { 'pregate.py': MAIN['pregate.py'] })),
      unreadable: check(runtime('unreadable', MAIN), 'no-such-ref'),
      empty: check(runtime('empty', { ...MAIN, 'pregate.py': '' })),
    };
    // F3 a shared bare clone whose local main is months old (msb1 12-19) → the check reads origin's tip, not the stale ref.
    // F4 origin unreachable → throws (the CLI reports unmeasured).
    const tip = git('rev-parse', 'HEAD').stdout.trim();
    const hub = join(ctx.universeRoot, 'hub.git');
    spawnSync('git', ['clone', '-q', '--bare', repo, hub]);
    spawnSync('git', ['-C', hub, 'update-ref', 'refs/heads/main', oldSha]);
    let originTip = ''; try { originTip = originMainSha(hub); } catch { originTip = 'threw'; }
    const viaOrigin = originTip === tip ? pregateRuntimeDrift({ runtimeDir: join(ctx.universeRoot, 'same'), files: FILES, readMain: gitMainReader(hub, originTip) }) : null;
    const staleLocal = check(join(ctx.universeRoot, 'same'), oldSha);
    spawnSync('git', ['-C', hub, 'remote', 'set-url', 'origin', join(ctx.universeRoot, 'no-such-origin')]);
    let deadOrigin = 'returned'; try { originMainSha(hub); } catch { deadOrigin = 'threw'; }
    ctx.recorder.event('pregate-runtime-origin', { originTipMatches: originTip === tip, viaOrigin: viaOrigin?.ok ?? null, staleLocal: staleLocal.rows.map(r => r.state), deadOrigin });
    if (originTip !== tip || viaOrigin?.ok !== true || staleLocal.ok || deadOrigin !== 'threw') {
      return { ok: false, reason: 'origin main tip', diff: JSON.stringify({ originTip, tip, viaOrigin: viaOrigin?.line, staleLocal: staleLocal.line, deadOrigin }) };
    }
    const states = Object.fromEntries(Object.entries(seen).map(([k, r]) => [k, { ok: r.ok, states: r.rows.map((x) => x.state) }]));
    ctx.recorder.event('pregate-runtime-drift', { states, lines: Object.fromEntries(Object.entries(seen).map(([k, r]) => [k, r.line])) });
    const want = {
      same: { ok: true, states: ['same', 'same'] },
      old: { ok: false, states: ['drift', 'same'] },
      sameSize: { ok: false, states: ['drift', 'same'] },
      missing: { ok: false, states: ['same', 'runtime-missing'] },
      unreadable: { ok: false, states: ['unmeasured', 'unmeasured'] },
      empty: { ok: false, states: ['drift', 'same'] },
    };
    if (JSON.stringify(states) !== JSON.stringify(want)) return { ok: false, reason: 'drift states', diff: JSON.stringify({ states, want }) };
    if (!seen.old.line.includes('pregate.py drift') || !seen.missing.line.includes('promise-check.py runtime-missing')) {
      return { ok: false, reason: 'report line does not name the file and state', diff: JSON.stringify([seen.old.line, seen.missing.line]) };
    }
    return { ok: true };
  },
}];
