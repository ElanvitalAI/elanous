import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import { parseTestStrategy } from '../../../graph-runner/app-build/contracts.js';
import type { runShell } from '../../../shell-primitive/index.js';
import type { SimWorldScenario } from '../types.js';

// The injected sandbox profile and shell model the macOS boundary. The Linux
// child really runs the generated tests, but the kernel sandbox is NOT measured.
const suite = `import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('mkdtemp and mkdir', () => { const d = mkdtempSync(join(tmpdir(), 'generated-')); mkdirSync(join(d, 'nested')); expect(existsSync(join(d, 'nested'))).toBe(true); console.log('CREATED_MKDTEMP_MKDIR'); });`;
const files = [{ path: 'app.test.ts', content: suite }];
const strategyInput = [{ id: 'tmp', kind: 'unit', target: 'mkdtemp and mkdir', testFile: 'app.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './app.test.ts'] }];
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-SANDBOX-TMPDIR-CANONICAL-DOOR',
  title: 'Canonical scratch reaches generated app tests and EPERM is refused',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-door-')));
    const failures: string[] = [];
    const check = (part: string, ok: boolean, expected: unknown, observed: unknown) => {
      if (!ok) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    try {
      const real = join(root, 'private', 'var', 'folders', 'scratch');
      const alias = join(root, 'var', 'folders', 'scratch');
      mkdirSync(real, { recursive: true, mode: 0o700 });
      mkdirSync(join(root, 'var', 'folders'), { recursive: true, mode: 0o700 });
      symlinkSync(real, alias);
      const sources = join(root, 'sources'); mkdirSync(sources, { mode: 0o700 });
      const ownerId = 'synthetic-owner', userSlug = 'syntheticowner', runId = 'run-one', appSlug = 'synthetic-app', sourceHead = 'a'.repeat(40);
      const parent = join(sources, hash(ownerId), runId);
      const grant = { ownerId, userSlug, runId, appSlug, sourceRoot: join(parent, `${appSlug}-${'b'.repeat(32)}`), issuerExpiresAt: '2099-01-01T00:00:00.000Z', sourceHead };
      const fetcher = (async (url: URL | RequestInfo, init?: RequestInit) => {
        if (String(url).endsWith('/v1/members/owner')) return Response.json({ memberId: ownerId, userSlug });
        const body = JSON.parse(String(init?.body));
        if (body.action === 'reserve') { mkdirSync(parent, { recursive: true, mode: 0o700 }); writeFileSync(join(parent, `${appSlug}.claim.json`), JSON.stringify({ ...grant, root: grant.sourceRoot }), { mode: 0o600 }); return Response.json(grant); }
        if (body.action === 'attest') return Response.json(grant);
        return Response.json({}, { status: 400 });
      }) as typeof fetch;
      let deny = false;
      const observations: Array<{ env: Record<string, string>; read: string; write: string; cwd: string; canonical: string; command: string[]; output: string }> = [];
      let profile = { readRoot: '', writeRoot: '' };
      const shell: typeof runShell = async request => {
        const command = request.command;
        const env = Object.fromEntries(command.filter(x => /^(HOME|TMPDIR|TEMP|TMP)=/.test(x)).map(x => { const at = x.indexOf('='); return [x.slice(0, at), x.slice(at + 1)]; }));
        let output = 'EPERM: injected temporary directory write failure';
        let exitCode = 1;
        if (!deny) {
          const i = command.indexOf('-p');
          const result = spawnSync(command[i + 2]!, command.slice(i + 3), { cwd: String(request.cwd), env: { ...env, NODE_ENV: 'test', PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, encoding: 'utf8' });
          output = (result.stdout ?? '') + (result.stderr ?? '') + (result.error ? String(result.error) : '');
          exitCode = result.status ?? 1;
        }
        observations.push({ env, read: profile.readRoot, write: profile.writeRoot, cwd: String(request.cwd), canonical: realpathSync(String(request.cwd)), command, output });
        return { exitCode, stdout: output, stderr: '', elapsedMs: 0, approvalKey: 'synthetic', outcome: 'exit', sandboxed: true, sandboxTool: 'sandbox-exec', truncated: false };
      };
      const build = createBuildExecution({ sourceRoot: sources, scratchRoot: alias, sourceHead, fetcher, shell, platform: 'darwin',
        getSession: () => ({ nexusUrl: 'https://synthetic.invalid', sessionToken: 'aps_synthetic' }),
        sandboxProfile: input => { profile = { readRoot: input.readRoot, writeRoot: input.writeRoot }; return `synthetic-write-rule:${input.writeRoot}`; },
      });
      const reserved = await build.reserve(ownerId, runId, appSlug);
      const strategy = parseTestStrategy(strategyInput, files);
      let report: Awaited<ReturnType<typeof build.verify>> | undefined;
      let successError: string | undefined;
      try { report = await build.verify(reserved, files, undefined, strategy); } catch (error) { successError = String(error); }
      const first = observations[0];
      const expectedPath = first?.canonical ?? '(canonical child under ' + real + ')';
      const paths = first && [first.env.HOME, first.env.TMPDIR, first.env.TEMP, first.env.TMP, first.read, first.write, first.cwd];
      check('C1 canonical env and write rule', !!first && expectedPath.startsWith(real + '/') && paths!.every(p => p === expectedPath) && first.command.includes(`synthetic-write-rule:${expectedPath}`), expectedPath, paths ?? successError);
      check('C1 generated mkdtemp and mkdir', !!report?.passed && report.diagnostic.includes('CREATED_MKDTEMP_MKDIR'), 'passed and CREATED_MKDTEMP_MKDIR', report ? { passed: report.passed, diagnostic: report.diagnostic } : successError);
      check('U1 contract-selected test through shipped verify', report?.testReceipts?.length === 1 && report.testReceipts[0]?.strategyId === strategy[0]?.id && report.testReceipts[0]?.passed === true && observations.length === 2, { strategyId: 'tmp', passed: true, shellCalls: 2 }, report ? { receipts: report.testReceipts, shellCalls: observations.length } : successError);
      deny = true;
      let failed: Awaited<ReturnType<typeof build.verify>> | undefined;
      let failureError: string | undefined;
      try { failed = await build.verify(reserved, files, undefined, strategy); } catch (error) { failureError = String(error); }
      check('E1 EPERM is refused and recorded', failed?.passed === false && failed.diagnostic.includes('EPERM') && failed.testReceipts?.[0]?.passed === false, { passed: false, diagnostic: 'EPERM', receiptPassed: false }, failed ? { passed: failed.passed, diagnostic: failed.diagnostic, receipts: failed.testReceipts } : failureError);
      let invalidRefused = false;
      let invalidReason: unknown = 'no error';
      try { await build.verify(reserved, files, undefined, [{ ...strategy[0]!, command: ['bun', 'test', './wrong.test.ts'] }]); } catch (error) { invalidReason = String(error); invalidRefused = error instanceof Error && error.message === 'test strategy invalid or missing planned test file'; }
      check('E1 wrong contract test command is refused', invalidRefused, 'test strategy invalid or missing planned test file', invalidReason);
      ctx.recorder.event('app-build.tmpdir-door', { inputAlias: alias, realScratch: real, expectedPath, env: first?.env, readRule: first?.read, writeRule: first?.write, command: first?.command, generatedTest: report?.diagnostic ?? successError, eperm: failed?.diagnostic ?? failureError, kernelSandbox: 'not measured: injected Linux boundary' });
    } catch (error) {
      for (const part of ['C1 canonical and creation', 'E1 EPERM and wrong input', 'U1 shipped entry']) {
        failures.push(`${part}: expected completed observation, observed ${String(error)}`);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
