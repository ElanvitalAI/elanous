// Exercise the production boot door in an isolated HOME; only the HTTP listener is fake.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `NEXUS-PORT-${DEFAULT_NEXUS_HTTP_PORT}-PROBE-REST-C1`,
  title: 'Production Nexus rejects an incorrect port',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(join(home, '.elanous'), { recursive: true });
    const entry = pathToFileURL(resolve(import.meta.dir, '../../../nexus/index.ts')).href;
    const script = `
      import { runNexus } from ${JSON.stringify(entry)};
      let stopped = false;
      try {
        const handle = await runNexus({ detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false, noAuth: true,
          httpHost: '127.0.0.1', httpStartPort: 31416, skipSupervisor: true, mcpEnabled: false,
          skipRestoreFromPending: true, skipEnvMigration: true, registerDaemonTab: false,
          registerSettingsTab: false, skipPushcutChannel: true, skipPwaChannel: true,
          skipTelegramChannel: true, skipDiscordChannel: true, skipTerminalChannel: true,
          skipIntentPrediction: true, autoMountShare: false, skipHeadlessSetupCheckForTesting: true,
          warmCapturedEnvForTesting: () => {}, cleanGhostTailscaleServeFn: async () => {},
          startNexusHttpServerFn: () => ({ hostname: '127.0.0.1', port: 31416,
            url: 'http://127.0.0.1:31416', stop: () => { stopped = true; } }) });
        await handle.release();
        console.log('RESULT=accepted');
      } catch (error) { console.log('RESULT=' + (stopped && String(error).includes('nexus port policy:') ? 'refused' : String(error))); }
      process.exit(0);
    `;
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: home, stdout: 'pipe', stderr: 'pipe', env: { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin', TMPDIR: ctx.universeRoot } });
    const [stdout, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0 || !stdout.includes('RESULT=refused')) return simWorldFailure(`production boot was not refused: exit=${code} ${stdout.match(/RESULT=[^\n]*/)?.[0] ?? 'no result'}`, 'production boot was not refused');
    ctx.recorder.event('production-port-refused', { port: 31416 });
    // A separate live listener reports its real dynamic port. The Guardian probe uses the normal runtime sidecar.
    const state = join(ctx.universeRoot, 'pulse');
    mkdirSync(join(state, 'nexus'), { recursive: true });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (): Response => Response.json({ ok: true, bindPort: server.port }) });
    try {
      writeFileSync(join(state, 'nexus/runtime.json'), JSON.stringify({ pid: process.pid, startedAt: '2026-01-01', nexusVersion: '1', phase: 'test', httpPort: server.port }));
      const probe = pathToFileURL(resolve(import.meta.dir, '../../../kit/nexus-pulse/index.ts')).href;
      const child = Bun.spawn([process.execPath, '-e', `import { probeNexusPulse } from ${JSON.stringify(probe)}; probeNexusPulse(${JSON.stringify(state)}); probeNexusPulse(${JSON.stringify(state)});`], { stdout: 'pipe', stderr: 'pipe' });
      const [out, err, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (rc !== 0) return simWorldFailure('pulse probe failed', `${out} ${err}`);
      const rows = readFileSync(join(state, 'loop-agents/guardian/nexus-probes.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      if (rows.length !== 2 || rows.some(row => row.port !== server.port || row.status !== 'ok')) return simWorldFailure('pulse ledger does not record both actual ports', JSON.stringify(rows));
      ctx.recorder.event('pulse-ledger', { rows: rows.length });
    } finally { server.stop(); }
    return { ok: true };
  },
}];
