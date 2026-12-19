// Exercise the Nexus boot wire and its real MCP registrar with isolated fake devices.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runNexus } from '../../../nexus/index.js';
import { registerMcpClients, type McpClientsHandle } from '../../../nexus/boot/register-mcp-clients.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-MCP-OS-GUARD',
  title: 'Nexus skips unavailable MCP clients without blocking startup',
  async run(ctx) {
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    const executable = join(bin, 'mcp-server');
    writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const missing = join(bin, 'missing-mcp');
    const warnings: string[] = [];
    const spawned: string[] = [];
    const runtimes: string[] = [];
    let httpStarted = false;
    let registrationSettled = false;
    let httpStartedBeforeRegistrationSettled = false;
    let expireSlow: (() => void) | undefined;
    let registration: Promise<McpClientsHandle> | undefined;
    const servers = [
      { id: 'mac-only', transport: 'stdio' as const, command: [executable], os: ['darwin'] },
      { id: 'missing', transport: 'stdio' as const, command: [missing] },
      { id: 'slow', transport: 'stdio' as const, command: [executable], handshakeTimeoutMs: 25 },
      { id: 'healthy', transport: 'stdio' as const, command: [executable], authorizedTools: ['ping'] },
    ];
    const nexus = await runNexus({
      detachForTesting: true, skipHttpServer: false, skipSupervisor: true, skipRuntimeApi: true,
      skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true,
      skipTerminalChannel: true, skipDiscordChannel: true, skipIntentPrediction: true,
      skipEnvMigration: true, skipRestoreFromPending: true, registerDaemonTab: false,
      registerSettingsTab: false,
      getMcpUserConfigForTesting: () => ({ mcp: { servers } } as never),
      registerMcpClientsFn: (opts) => {
        registration = registerMcpClients({
          ...opts,
          logger: { info: () => {}, warn: line => warnings.push(line) },
          registerRuntime: (runtime) => { runtimes.push(runtime.id); },
          unregisterRuntime: () => undefined,
          setTimeoutFn: (cb, ms) => {
            if (ms === 25) { expireSlow = cb; return {}; }
            return setTimeout(cb, ms);
          },
          clearTimeoutFn: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
          createClient: spec => {
            spawned.push(spec.id);
            return {
              start: spec.id === 'slow' ? () => new Promise<void>(() => {}) : async () => {},
              listTools: async () => spec.id === 'healthy' ? [{ name: 'ping', inputSchema: { type: 'object' } }] : [],
              callTool: async () => ({ content: [] }),
              dispose: async () => {},
            };
          },
        });
        void registration.then(() => { registrationSettled = true; }, () => { registrationSettled = true; });
        return registration;
      },
      startNexusHttpServerFn: (() => {
        httpStarted = true;
        httpStartedBeforeRegistrationSettled = !registrationSettled;
        return { port: 1, stop: () => {} } as never;
      }) as typeof import('../../../nexus/api/http-server.js').startNexusHttpServer,
    });
    if (!nexus || !registration) return { ok: false, diff: 'Nexus did not start registration', reason: 'Nexus did not start registration' };
    try {
      // Release the simulated handshake deadline only after HTTP startup has returned.
      for (let i = 0; i < 100 && !expireSlow; i++) await Promise.resolve();
      if (!expireSlow) return { ok: false, diff: 'slow handshake was not attempted', reason: 'slow handshake was not attempted' };
      expireSlow();
      const handle = await registration;
      const checks = [
        { name: 'Linux skips macOS-only MCP with one warning', ok: process.platform === 'linux' && !spawned.includes('mac-only') && warnings.filter(w => w.includes('mac-only')).length === 1 },
        { name: 'missing executable is skipped with one warning', ok: !spawned.includes('missing') && warnings.filter(w => w.includes('missing')).length === 1 },
        { name: 'registration timeout does not block Nexus startup', ok: httpStarted && httpStartedBeforeRegistrationSettled && handle.perServer.slow?.status === 'failed' && warnings.some(w => w.includes('slow') && w.includes('timeout')) },
        { name: 'supported executable registers its tool', ok: handle.perServer.healthy?.status === 'ready' && handle.registered === 1 && runtimes.includes('healthy.ping') },
      ];
      ctx.recorder.event('mcp-boot', { platform: process.platform, spawned, warnings, runtimes, httpStarted, checks });
      const failed = checks.find(check => !check.ok);
      return failed ? { ok: false, diff: failed.name, reason: failed.name } : { ok: true };
    } finally {
      await nexus.release();
    }
  },
}];
