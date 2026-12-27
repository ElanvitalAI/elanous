import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
// #52967: bin/elanous.mjs itself loads own-bun.ts before any command, to move to the copy's own Bun. That one file belongs to the start; the rest of nexus does not.
const forbidden = /^src\/(?:index\.ts|cli\/(?:[^/]+-cli|doctor-fix|doctor-bundle|doctor-llm-assist)\.ts|(?:dashboard|ui|browser-cdp|fleet|self-implement|graph-runner|core-turn|vault|nexus(?!\/install\/own-bun\.ts$)|llm|loop-agent|judge-butler|release-loop|task-orchestrator|auto-research|cft|conductor|daemon|discord|telegram|agent)\/)/;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-LIGHT-ENTRY',
  title: 'Doctor help, version and remedy skip diagnostic subsystems',
  async run(ctx) {
    const root = ctx.universeRoot;
    const wrapper = join(root, 'trace.mjs');
    // A fresh process per path prevents the module cache from hiding eager imports.
    writeFileSync(wrapper, `import { readFileSync, writeFileSync } from 'node:fs';
      const seen = [];
      Bun.plugin({ name: 'doctor-imports', setup(build) {
        build.onLoad({ filter: /[\\\\/]src[\\\\/].*\\.tsx?$/ }, ({ path }) => {
          seen.push(path);
          return { contents: readFileSync(path, 'utf8'), loader: path.endsWith('x') ? 'tsx' : 'ts' };
        });
      }});
      globalThis.fetch = async () => new Response(null, { status: 503 });
      process.on('exit', () => writeFileSync(process.env.TRACE_FILE, JSON.stringify(seen)));
      process.argv[1] = ${JSON.stringify(join(repo, 'bin/elanous.mjs'))};
      await import(process.argv[1]);`);
    for (const [args, status, output, required] of [
      [['--version'], 0, /^\d+\.\d+\.\d+\S* .*([a-f0-9]{7,40}|unknown)$/m, 'src/version/build-stamp.ts'],
      [['doctor', '--help'], 0, /Usage: elanous doctor .*--upgrade.*remedy \[options\].*pregate-runtime \[options\].*host \[options\] <host>/s, 'src/cli/doctor-entry.ts'],
      [['doctor', '--version'], 1, /unknown option '--version'/, 'src/cli/doctor-entry.ts'],
      [['doctor', 'remedy', '--help'], 0, /Usage: elanous doctor remedy .*--symptom <code>/s, 'src/cli/doctor-entry.ts'],
      [['doctor', 'remedy', '--json', '--symptom='], 1, /"http-503".*"FIRSTRUN_DEPS_MISSING"/s, 'apps/desktop/src/doctor-remedy.ts'],
    ] as const) {
      const trace = join(root, args.join('_') + '.json');
      const start = performance.now();
      const result = await simCli(args, { mode: 'spawn', stateRoot: root, entrypoint: wrapper, injectTestFlag: false,
        allowPaths: [[], ['doctor']], env: { HOME: root, LOCALAPPDATA: root, TRACE_FILE: trace, NO_COLOR: '1' } });
      const modules = (JSON.parse(readFileSync(trace, 'utf8')) as string[]).map(path => relative(repo, path).replaceAll('\\', '/'));
      const hits = modules.filter(path => forbidden.test(path) || (path.endsWith('/doctor-remedy.ts') && path !== required));
      ctx.recorder.event('doctor.imports', { args, elapsedMs: Math.round(performance.now() - start), loaded: modules.length, forbidden: hits, status: result.exitCode });
      if (hits.length || !modules.includes(required) || result.exitCode !== status || !output.test(result.stdout + result.stderr)) {
        return { ok: false, diff: `${args.join(' ')} expected rc=${status}, required=${required}, forbidden=[]; observed rc=${result.exitCode}, requiredLoaded=${modules.includes(required)}, forbidden=[${hits.slice(0, 8).join(', ')}], output=${(result.stdout + result.stderr).slice(0, 160)}` };
      }
    }
    return { ok: true };
  },
}];
