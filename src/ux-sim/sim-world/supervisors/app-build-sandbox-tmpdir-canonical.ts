import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import type { runShell } from '../../../shell-primitive/index.js';
import type { SimWorldScenario } from '../types.js';

// APP-BUILD-SANDBOX-TMPDIR-CANONICAL — a generated app's tests EPERMed inside the macOS build sandbox: mkdtemp handed out the
// /var alias of the scratch, the sandbox profile allowed only the real /private/var path. The host now canonicalizes the scratch
// once and gives HOME/TMPDIR/TEMP/TMP and the profile's write root ONE real path. The scene builds a host on a symlinked scratch
// alias, checks the sandboxed command's env and profile carry no alias, and — on a Mac with sandbox-exec — runs a real suite.

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

function host(root: string, scratchRoot: string, synthetic: boolean) {
  const sourceRoot = join(root, 'sources'); mkdirSync(sourceRoot, { recursive: true, mode: 0o700 });
  const ownerId = 'synthetic-owner'; const appSlug = 'synthetic-app'; const runId = `run-${synthetic ? 's' : 'r'}`;
  const sourceHead = 'a'.repeat(40); const userSlug = 'syntheticowner';
  const parent = join(sourceRoot, sha(ownerId), runId);
  const grant = { ownerId, userSlug, runId, appSlug, sourceRoot: join(parent, `${appSlug}-${'b'.repeat(32)}`), issuerExpiresAt: '2099-01-01T00:00:00.000Z', sourceHead };
  const fetcher = (async (url: URL | RequestInfo, init?: RequestInit) => {
    if (String(url).endsWith('/v1/members/owner')) return Response.json({ memberId: ownerId, userSlug });
    const body = JSON.parse(String(init?.body)) as { action: string };
    if (body.action === 'reserve') {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      writeFileSync(join(parent, `${appSlug}.claim.json`), JSON.stringify({ ...grant, root: grant.sourceRoot }), { mode: 0o600 });
      return Response.json(grant);
    }
    if (body.action === 'attest') return Response.json(grant);
    return Response.json({}, { status: 400 });
  }) as typeof fetch;
  const commands: Parameters<typeof runShell>[0][] = []; const profiles: { readRoot: string; writeRoot: string }[] = [];
  const shell = (async (request) => {
    commands.push(request);
    return { exitCode: 0, stdout: '1 pass\n0 fail', stderr: '', outcome: 'exit', sandboxed: true, sandboxTool: 'sandbox-exec', truncated: false };
  }) as typeof runShell;
  const options = {
    sourceRoot, scratchRoot, sourceHead, fetcher,
    getSession: () => ({ nexusUrl: 'https://synthetic.invalid', sessionToken: 'aps_synthetic' }),
    ...(synthetic ? {
      shell, platform: 'darwin' as const,
      sandboxProfile: (input: { readRoot: string; writeRoot: string }) => { profiles.push({ readRoot: input.readRoot, writeRoot: input.writeRoot }); return 'synthetic-profile'; },
    } : {}),
  };
  return { grant, commands, profiles, build: createBuildExecution(options as Parameters<typeof createBuildExecution>[0]) };
}

const generatedSuite = (outside: string) => [
  'import { expect, test } from "bun:test";',
  'import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";',
  'import { tmpdir } from "node:os";',
  'import { join } from "node:path";',
  'test("mkdtemp + nested mkdir under tmpdir", () => {',
  '  const dir = mkdtempSync(join(tmpdir(), "app-"));',
  '  mkdirSync(join(dir, "a", "b"), { recursive: true });',
  '  writeFileSync(join(dir, "a", "b", "x.json"), "{}");',
  '  rmSync(dir, { recursive: true, force: true });',
  '});',
  'test("tmpdir is its own realpath", () => { expect(tmpdir()).toBe(realpathSync(tmpdir())); });',
  `test("mkdir outside the app root is denied", () => { expect(() => mkdirSync(join(${JSON.stringify(outside)}, "escape"))).toThrow(); });`,
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-SANDBOX-TMPDIR-CANONICAL',
  title: 'A symlinked build scratch still gives the sandboxed app one real HOME/TMPDIR and 0 EPERM',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-tmpdir-')));
    try {
      const realScratch = join(root, 'real-scratch'); const alias = join(root, 'var-alias-scratch'); const outside = join(root, 'outside');
      mkdirSync(realScratch, { mode: 0o700 }); mkdirSync(outside, { mode: 0o700 }); symlinkSync(realScratch, alias);

      // 1 · synthetic sandbox: what the host hands sandbox-exec
      const s = host(join(root, 's'), alias, true);
      const grant = await s.build.reserve(s.grant.ownerId, s.grant.runId, s.grant.appSlug);
      const report = await s.build.verify(grant, [{ path: 'app.test.ts', content: 'import { test } from "bun:test"; test("ok", () => {});' }]);
      const argv = s.commands[0]?.command ?? [];
      const env = Object.fromEntries(argv.filter(a => /^(HOME|TMPDIR|TEMP|TMP)=/u.test(a)).map(a => a.split('=', 2) as [string, string]));
      const paths = [...Object.values(env), s.profiles[0]?.readRoot, s.profiles[0]?.writeRoot, String(s.commands[0]?.cwd ?? '')];
      if (!report.passed || Object.keys(env).length !== 4) return { ok: false, diff: `sandboxed env: ${JSON.stringify(env)} passed=${report.passed}` };
      if (new Set(paths).size !== 1) return { ok: false, diff: `HOME/TMPDIR/TEMP/TMP/profile/cwd are not one path: ${JSON.stringify(paths)}` };
      if (paths.some(p => !p || p.startsWith(alias) || !p.startsWith(realScratch))) {
        return { ok: false, diff: `alias or non-real path reached the sandbox: ${paths[0]}` };
      }

      // 2 · real sandbox-exec (macOS) — the generated app's temp-dir tests pass, the escape is denied
      let real = 'skipped(no sandbox-exec)';
      if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
        const r = host(join(root, 'r'), alias, false);
        const g = await r.build.reserve(r.grant.ownerId, r.grant.runId, r.grant.appSlug);
        let run: Awaited<ReturnType<typeof r.build.verify>> | null = null;
        try { run = await r.build.verify(g, [{ path: 'generated-app.test.ts', content: generatedSuite(outside) }]); }
        catch (e) {
          // SimKit's own sandbox: a nested sandbox-exec cannot apply. Only that refusal is a skip (the darwin unit test in
          // build-execution.test.ts runs the real suite outside SimKit) — any other error is a failure.
          if (!(e instanceof Error && e.message === 'BUILD_SANDBOX_UNAVAILABLE')) throw e;
        }
        if (run === null) real = 'skipped(nested sandbox: sandbox-exec cannot apply inside the sim sandbox)';
        else if (!run.passed || /EPERM/u.test(run.diagnostic) || !run.diagnostic.includes('3 pass') || existsSync(join(outside, 'escape'))) {
          return { ok: false, diff: `real sandbox: passed=${run.passed} ${run.diagnostic.slice(0, 400)}` };
        } else real = '3 pass · 0 EPERM';
      }
      ctx.recorder.event('supervisors.app-build-sandbox-tmpdir', { onePath: true, alias: false, real });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
