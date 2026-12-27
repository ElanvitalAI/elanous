import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runAppBuild } from '../../../agent/app-build-plugin.js';
import { runLocalAppBuild } from '../../../graph-runner/app-build/local-build.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/APP-BUILD-START-WITHOUT-MEMBER-BINDING.yaml'), 'utf8')).fixtures as { ask: string; workspaceDir: string };
const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });

// No member binding anywhere: the daemon turn carries a working directory (the owner device) and nothing else.
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const cwd = join(ctx.universeRoot, fixture.workspaceDir);
  mkdirSync(cwd, { recursive: true });
  const local = (input: { ask: string; capabilities?: unknown; cwd: string }) => runLocalAppBuild(input, {
    addressDoor: async () => 'open',
    probe: async () => ({ llmSecrets: [], secretNames: [], local: { tools: [] } }),
    start: async () => ({ started: false, reason: 'sim: no process started' }),
  });
  const started = await runAppBuild('app_build', { ask: fixture.ask }, { surface: 'tui', cliToolCwd: cwd }, { localRun: local });
  if (started.status !== 'local-build' || started.needsConnection || started.code) return fail('start-needs-connection', started);
  if (!started.local?.workspace.startsWith(cwd) || !started.local.files.includes('eln-app.json')) return fail('local-workspace', started.local);
  if (started.publish?.status !== 'needs_connection' || started.publish.code !== 'VERIFIED_OWNER_REQUIRED'
    || !started.publish.message.includes('회원 연결 필요')) return fail('publish-gate', started.publish);
  // Edge: outside the owner path (external agent, no cwd) the result stays what main gives today.
  const external = await runAppBuild('app_build', { ask: fixture.ask }, { surface: 'tui', cliToolCwd: cwd, requestOrigin: 'external-agent' }, { localRun: local });
  const noCwd = await runAppBuild('app_build', { ask: fixture.ask }, { surface: 'tui' }, { localRun: local });
  if (external.status !== 'rejected' || noCwd.status !== 'needs_connection') return fail('edge-unchanged', { external, noCwd });
  ctx.recorder.event('app-build-start-unbound', { status: started.status, publish: started.publish.status, choices: started.local.choices.length });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'APP-BUILD-START-WITHOUT-MEMBER-BINDING', title: 'app_build starts, plans and builds locally without a member binding; publish says needs_connection', run }];
