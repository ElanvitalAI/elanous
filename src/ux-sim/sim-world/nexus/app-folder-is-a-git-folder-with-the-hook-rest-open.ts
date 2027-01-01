// APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK-REST-OPEN — Nexus build/device proof.
// This scene enters createBuildExecution through its reservation, sandbox verification, and
// app_create materializer. The shell and control endpoint are fake outside devices; the
// build host and artifact writer remain product code.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { runShell } from '../../../shell-primitive/index.js';
import { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OWNER = 'sim-owner';
const APP = 'sim-app';
const HEAD = 'a'.repeat(40);
const USER = 'simuser';
const SOURCE = [{ path: 'backend/main.ts', content: 'export const fetch = () => new Response("ok");' }];
const STRATEGY = [{ id: 'device-check', kind: 'api' as const, target: 'the simulator runs the declared app test',
  testFile: 'tests/device.test.ts', device: 'bun-test-sandbox' as const,
  command: ['bun', 'test', './tests/device.test.ts'] as ['bun', 'test', string] }];
const TEST = { path: 'tests/device.test.ts', content: 'import {test,expect} from "bun:test"; test("device",()=>expect(true).toBe(true));' };

type Grant = { ownerId: string; userSlug: string; runId: string; appSlug: string; sourceRoot: string;
  issuerExpiresAt: string; sourceHead: string };

function makeHost(root: string, runId: string, existing: boolean) {
  const ownerHash = createHash('sha256').update(OWNER).digest('hex');
  const sourceRoot = join(root, 'sources', ownerHash, runId, APP + '-0123456789abcdef0123456789abcdef');
  const parent = join(root, 'sources', ownerHash, runId);
  const grant: Grant = { ownerId: OWNER, userSlug: USER, runId, appSlug: APP, sourceRoot,
    issuerExpiresAt: '2099-01-01T00:00:00.000Z', sourceHead: HEAD };
  const commands: Parameters<typeof runShell>[0][] = [];
  const fetcher = (async (url: URL | RequestInfo, options?: RequestInit) => {
    if (String(url).endsWith('/v1/members/owner')) return Response.json({ memberId: OWNER, userSlug: USER });
    const body = JSON.parse(String(options?.body)) as { action?: string };
    if (body.action === 'reserve') {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      writeFileSync(join(parent, APP + '.claim.json'), JSON.stringify({ ...grant, root: sourceRoot }), { mode: 0o600 });
      if (existing) {
        mkdirSync(sourceRoot, { mode: 0o700 });
        writeFileSync(join(sourceRoot, 'keep.txt'), 'do-not-touch', { mode: 0o600 });
      }
      return Response.json(grant);
    }
    if (body.action === 'attest') return Response.json(grant);
    return Response.json({ status: 'not-used' });
  }) as typeof fetch;
  const shell = (async request => {
    commands.push(request);
    return { exitCode: 0, stdout: 'simulator passed\n', stderr: '', outcome: 'exit', sandboxed: true,
      sandboxTool: 'sandbox-exec', truncated: false };
  }) as typeof runShell;
  const host = createBuildExecution({ sourceRoot: join(root, 'sources'), scratchRoot: join(root, 'scratch-' + runId),
    sourceHead: HEAD, fetcher, getSession: () => ({ nexusUrl: 'https://synthetic.invalid', sessionToken: 'aps_simulator' }),
    shell, platform: 'darwin', sandboxProfile: () => 'synthetic-sandbox-profile' });
  return { host, grant, commands, sourceRoot };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK-REST-OPEN',
  title: 'Nexus builds on a simulator and refuses an existing app folder without changing it',
  async run(ctx) {
    const built = makeHost(ctx.universeRoot, 'sim-run', false);
    const grant = await built.host.reserve(OWNER, 'sim-run', APP);
    const report = await built.host.verify(grant, [...SOURCE, TEST], undefined, STRATEGY);
    const receipt = report.testReceipts?.[0];
    // Independent literal check for C1: the shipped build path measured the fake device.
    if (report.passed !== true || receipt?.device !== 'bun-test-sandbox' || receipt.passed !== true
      || built.commands.length !== 2) {
      return simWorldFailure('C1 build sim device nexus', `expected a passing suite and device receipt, observed ${JSON.stringify({
        passed: report.passed, device: receipt?.device, receiptPassed: receipt?.passed, commands: built.commands.length })}`);
    }
    await built.host.materialize(grant, [...SOURCE, TEST], { runtime: { startCommand: ['bun', 'backend/main.ts'], healthPath: '/health' } });
    if (!existsSync(join(grant.sourceRoot, 'source-artifact.json'))
      || readFileSync(join(grant.sourceRoot, 'backend/main.ts'), 'utf8') !== SOURCE[0]!.content) {
      return simWorldFailure('C1 materialize build artifact', 'expected app_create to write the verified source artifact');
    }
    ctx.recorder.event('nexus.app-build.device', { device: 'bun-test-sandbox', passed: true, materialized: true });

    const existing = makeHost(ctx.universeRoot, 'existing-run', true);
    const existingGrant = await existing.host.reserve(OWNER, 'existing-run', APP);
    const before = readdirSync(existing.sourceRoot).sort();
    let refused = false;
    try { await existing.host.materialize(existingGrant, SOURCE, {}); }
    catch { refused = true; }
    const after = readdirSync(existing.sourceRoot).sort();
    // Independent literal check for E1: app_create's exclusive directory creation refuses
    // the existing folder and leaves its sentinel and directory listing byte-for-byte intact.
    if (!refused || JSON.stringify(before) !== JSON.stringify(['keep.txt'])
      || JSON.stringify(after) !== JSON.stringify(['keep.txt'])
      || readFileSync(join(existing.sourceRoot, 'keep.txt'), 'utf8') !== 'do-not-touch') {
      return simWorldFailure('E1 existing folders are refused without modification', `expected refusal and unchanged sentinel, observed ${JSON.stringify({ refused, before, after })}`);
    }
    ctx.recorder.event('nexus.app-build.existing-folder', { refused: true, unchanged: true });
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
    return { ok: true };
  },
}];
