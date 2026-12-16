import { mkdirSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { packageImportClosure } from '../../../../scripts/ci-package-import-closure.js';
import { readInstallRecord, runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PKG-IMPORT-CLOSURE-GATE-PROOF',
  title: 'Package closure and rail boot recovery',
  async run(ctx) {
    const root = ctx.universeRoot;
    const put = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    const api = 'src/nexus/api/run.ts';
    const canvas = 'apps/desktop/canvas.tsx';
    const lazy = 'apps/desktop/lazy/index.ts';
    const scene = 'src/ux-sim/scene.ts';
    const paths = [api, canvas, lazy, scene, 'outside.ts'];
    put(api, "import '../../../apps/desktop/canvas.js';");
    put(canvas, "export const load = () => import('./lazy');");
    put(lazy, 'export {};');
    put(scene, "import '../../outside.js';");
    put('outside.ts', 'export {};');
    const scan = (...files: string[]) => {
      put('package.json', JSON.stringify({ files: ['src/', ...files] }));
      return packageImportClosure(root, paths);
    };
    const red = scan();
    const dynamic = scan(canvas);
    const green = scan(canvas, lazy);
    ctx.recorder.event('package-closure', { red, dynamic, green });
    if (red.join('|') !== 'apps/desktop/canvas.tsx <- src/nexus/api/run.ts|apps/desktop/lazy/index.ts <- apps/desktop/canvas.tsx'
      || dynamic.join('|') !== 'apps/desktop/lazy/index.ts <- apps/desktop/canvas.tsx' || green.length)
      return { ok: false, reason: 'U1/E1 closure mismatch', diff: JSON.stringify({ red, dynamic, green }) };

    paths.push('bin/run.mjs', 'resolve.ts');
    put('bin/run.mjs', "if (process.env.FEATURE) require('../outside.js'); export const entry = require.resolve('../resolve.js');");
    put('resolve.ts', 'export {};');
    const common = scan(canvas, lazy, 'bin/');
    ctx.recorder.event('conditional-require', { common });
    if (common.join('|') !== 'outside.ts <- bin/run.mjs|resolve.ts <- bin/run.mjs'
      || scan(canvas, lazy, 'bin/', 'outside.ts', 'resolve.ts').length)
      return { ok: false, reason: 'conditional require closure mismatch', diff: JSON.stringify(common) };

    const prior = 'versions/0.4.15-aaaaaaaaaaaa';
    const next = 'versions/0.4.16-dev.0-bbbbbbbbbbbb';
    const sha = 'b'.repeat(40);
    const link = join(root, 'current');
    const checkout = join(root, 'checkout');
    put('checkout/scripts/install.sh', '');
    put(prior + '/node_modules/elanous/bin/elanous.mjs', '');
    put('install.json', JSON.stringify({ versionDir: prior, commit: 'aaaaaaaaaaaa' }));
    symlinkSync(prior, link);
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
    const boots: string[] = [];
    let now = 0;
    let url = '';
    let verifiedPrevious = false;
    const alerts: string[] = [];
    const install = createRailInstallDevice('host-a', undefined, {
      origin: async () => checkout,
      async run(host, argv) {
        if (argv[0] === 'eln') return 'version ' + sha;
        if (argv[0] !== 'env') return argv.at(-1) === 'HEAD' ? sha : '';
        const result = await runUpdateThroughRailLedger({
          from: checkout, dev: argv.includes('--dev'), restart: argv.includes('--restart'), skipPwaBuild: true,
        }, {
          ledger: { stateRoot: root, host, env: { ELANOUS_ACTOR: 'OP' },
            incident: row => { raise(io, { ...row, by: 'STAGE-LEDGER' }, new Date()); } },
          checkout: {
            alert: text => alerts.push(text), installRoot: root, out: { log() {}, error() {} }, kickDocsIndex() {}, notice() {},
            git: (_, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? checkout : sha, stderr: '' }),
            run: () => {
              put(next + '/node_modules/elanous/bin/elanous.mjs', '');
              put(next + '/node_modules/elanous/apps/pwa/out/index.html', '<html>candidate</html>');
              put('install.json', JSON.stringify({ versionDir: next, commit: sha }));
              unlinkSync(link);
              symlinkSync(next, link);
              return { status: 0, stderr: '' };
            },
            restartEdgeRail: async () => { boots.push(readlinkSync(link)); return true; },
            railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => undefined,
              request: async target => { url = target; verifiedPrevious = readlinkSync(link) === prior; return Response.json({ ok: true, daemonSha: 'aaaaaaaaa' }); } },
          },
        });
        if (result.exitCode) throw new Error(result.reason);
        return '';
      },
    });
    const outcome = await install({ host: 'host-a', sha, env: { ELANOUS_ACTOR: 'OP' } });
    const owners = readIncidents(io).map(row => row.owner);
    const current = readlinkSync(link);
    const record = readInstallRecord(root)?.versionDir;
    const evidence = { outcome, owners, boots, current, record, url, now, verifiedPrevious };
    ctx.recorder.event('rail-boot', evidence);
    if (outcome.ok || alerts.length || !outcome.detail?.includes('health verified') || current !== prior || record !== prior || boots.join('|') !== next + '|' + prior
      || owners.join('|') !== 'GUARDIAN' || url !== `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}/v1/health` || !verifiedPrevious || !now)
      return { ok: false, reason: 'C2 stale daemon recovery mismatch', diff: JSON.stringify(evidence) };
    return { ok: true };
  },
}];
