// PROMISE-KEPT-NETWORK-PREFLIGHT-CHECK — Every blocked or slow preflight target (including grant-relay, ChatGPT, and both OpenAI targets)
// reports a genuinely applicable automatic alternative and Korean/English IT allow-list request text with the exact affected domains.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { embed, PS1 } from '../../../../scripts/network-preflight-embed.js';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { preflightPolicy, runNetworkPreflight, type FetchLike, type PreflightReport } from '../../../cli/network-preflight.js';
import { simWorldScenarios as baseScenarios } from './NETWORK-PREFLIGHT-CHECK.js';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');

const EXPECTED_ALTERNATIVES: Readonly<Record<string, readonly string[]>> = {
  'updates.elanous.ai': ['github-mirror', 'kit'],
  'github.com': ['updates-cdn', 'kit'],
  'release-assets.githubusercontent.com': ['updates-cdn', 'kit'],
  'objects.githubusercontent.com': ['updates-cdn', 'kit'],
  'registry.npmjs.org': ['updates-cdn', 'github-mirror', 'kit'],
  'grant.elanous.ai': ['chatgpt', 'openai-api', 'kit'],
  'chatgpt.com': ['openai-api', 'grant-relay'],
  'auth.openai.com': ['openai-api', 'grant-relay'],
  'api.openai.com': ['chatgpt', 'grant-relay'],
};

const ALL_EXPECTED_HOSTS = [
  'updates.elanous.ai',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'registry.npmjs.org',
  'grant.elanous.ai',
  'chatgpt.com',
  'auth.openai.com',
  'api.openai.com',
] as const;

export function powerShellRuntime(probe: (name: string) => boolean, notMeasured: () => void): string | undefined {
  const shell = ['pwsh', 'powershell'].find(probe);
  if (!shell) notMeasured();
  return shell;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-NETWORK-PREFLIGHT-CHECK',
    title: 'Every blocked or slow preflight target reports an automatic alternative and exact-domain IT request',
    async run(ctx) {
      // E1: Existing desktop/NETWORK-PREFLIGHT-CHECK assertions still hold.
      for (const base of baseScenarios) {
        const baseOut = await base.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'base') });
        if (!baseOut.ok) return baseOut;
      }

      const policy = preflightPolicy();
      let checks = 0;
      if (JSON.stringify(policy.targets.map(t => t.host)) !== JSON.stringify(ALL_EXPECTED_HOSTS)) {
        return simWorldFailure('Policy target list differs from the nine expected hosts', JSON.stringify(policy.targets.map(t => t.host)));
      }
      for (const target of policy.targets) {
        if (JSON.stringify(target.alternatives) !== JSON.stringify(EXPECTED_ALTERNATIVES[target.host])) {
          return simWorldFailure(`Policy alternatives differ for ${target.host}`, JSON.stringify(target.alternatives));
        }
      }

      // E1: Through the same CLI door, a healthy network must not produce alternatives or an IT request.
      {
        const outDir = join(ctx.universeRoot, `seed-${ctx.seed}`, 'all-pass');
        const stdout: string[] = [];
        const exitCodes: number[] = [];
        const program = new Command();
        registerDoctorCommand(program, {
          out: { log: (line) => stdout.push(line) },
          err: { error: (line) => { throw new Error(line); } },
          setExitCode: (code) => exitCodes.push(code),
          networkPreflight: () => runNetworkPreflight({ policy, fetchImpl: async () => ({ status: 200 }), now: () => 0, env: {}, platform: 'linux' }),
        });
        await program.parseAsync(['doctor', 'network', '--save', outDir], { from: 'user' });
        const report: PreflightReport = JSON.parse(readFileSync(join(outDir, 'network-preflight.json'), 'utf8'));
        const text = readFileSync(join(outDir, 'network-preflight.txt'), 'utf8');
        const alternatives = report.results.flatMap((row) => row.alternatives);
        if (report.results.some((row) => row.status !== 'pass') || alternatives.length || report.itRequest || exitCodes.length ||
            text.includes('자동 대안:') || text.includes('고객 IT 요청 문안') || stdout.join('\n').includes('Domains:')) {
          return simWorldFailure(`CLI all-pass: expected no alternatives, IT request or exit code; observed ${JSON.stringify({ statuses: report.results.map(r => r.status), alternatives, itRequest: report.itRequest, exitCodes, text, stdout })}`);
        }
        checks += 1;
      }

      // C1 + U1: Every target when blocked or slow
      // must go through the shipped `doctor network --save` CLI door, report an applicable alternative, and emit
      // Korean + English IT allow-list requests naming the exact affected domain.
      for (const [host, expectedAlts] of Object.entries(EXPECTED_ALTERNATIVES)) {
        for (const mode of ['blocked', 'slow'] as const) {
          const outDir = join(ctx.universeRoot, `seed-${ctx.seed}`, host.replaceAll('.', '_'), mode);
          let clockMs = 0;
          const fetchImpl: FetchLike = async (url) => {
            if (new URL(url).host !== host) return { status: 200 };
            if (mode === 'blocked') {
              const err = new Error('fetch failed');
              (err as { cause?: unknown }).cause = { code: 'ECONNREFUSED' };
              throw err;
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
            clockMs = policy.slowMs + 50;
            return { status: 200 };
          };

          const stdout: string[] = [];
          const exitCodes: number[] = [];
          const program = new Command();
          registerDoctorCommand(program, {
            out: { log: (line) => stdout.push(line) },
            err: { error: (line) => { throw new Error(line); } },
            setExitCode: (code) => exitCodes.push(code),
            networkPreflight: () => runNetworkPreflight({ policy, fetchImpl, now: () => clockMs, env: {}, platform: 'linux' }),
          });
          await program.parseAsync(['doctor', 'network', '--save', outDir], { from: 'user' });

          const expectedExit = mode === 'blocked' && policy.targets.find(t => t.host === host)!.required ? [1] : [];
          if (JSON.stringify(exitCodes) !== JSON.stringify(expectedExit)) {
            return simWorldFailure(`unexpected exit code for ${host} (${mode})`, `expected ${JSON.stringify(expectedExit)}, got ${JSON.stringify(exitCodes)}`);
          }

          const report: PreflightReport = JSON.parse(readFileSync(join(outDir, 'network-preflight.json'), 'utf8'));
          const summaryTxt = readFileSync(join(outDir, 'network-preflight.txt'), 'utf8');
          if (report.results.length !== ALL_EXPECTED_HOSTS.length || report.results.some(r => r.host !== host && r.status !== 'pass')) {
            return simWorldFailure(`${host} (${mode}): other targets must pass`, JSON.stringify(report.results.map(r => [r.host, r.status])));
          }
          const row = report.results.find((r) => r.host === host);
          if (!row || row.status !== mode) {
            return simWorldFailure(`${host} status mismatch`, `expected ${mode}, got ${row?.status ?? 'missing'}`);
          }
          const usableIds = row.alternatives.filter((a) => a.available).map((a) => a.id);
          // The grant relay promise requires a repair mirror or kit, not merely another AI provider.
          if (host === 'grant.elanous.ai' && !usableIds.some((id) => ['updates-cdn', 'github-mirror', 'kit'].includes(id))) {
            return simWorldFailure(`CLI ${host} (${mode}): expected an available mirror or offline repair kit; observed available alternatives ${JSON.stringify(usableIds)}`);
          }
          if (usableIds.length === 0 || JSON.stringify(usableIds) !== JSON.stringify([...expectedAlts])) {
            return simWorldFailure(
              `${host} (${mode}): missing applicable automatic alternatives`,
              `expected ${JSON.stringify(expectedAlts)}, got ${JSON.stringify(usableIds)}`,
            );
          }
          if (summaryTxt.includes('대안 없음 — 허용이 필요합니다.')) {
            return simWorldFailure(`${host} (${mode}): printed no-alternative fallback`, summaryTxt);
          }
          if (!summaryTxt.includes('사용 가능')) {
            return simWorldFailure(`${host} (${mode}): summary missing usable alternative marker`, summaryTxt);
          }
          if (report.itRequest?.ko.includes(`허용 대상 도메인: ${host}`) !== true || report.itRequest?.en.includes(`Domains: ${host}`) !== true) {
            return simWorldFailure(`${host} (${mode}): IT request missing exact domain`, JSON.stringify(report.itRequest));
          }
          const namedEn = /Domains: (.*)$/m.exec(report.itRequest.en)?.[1]?.split(', ') ?? [];
          const namedKo = /허용 대상 도메인: (.*)$/m.exec(report.itRequest.ko)?.[1]?.split(', ') ?? [];
          if (JSON.stringify(namedEn) !== JSON.stringify([host]) || JSON.stringify(namedKo) !== JSON.stringify([host])) {
            return simWorldFailure(`${host} (${mode}): expected exact domains [${host}] in both languages; observed ko=${JSON.stringify(namedKo)} en=${JSON.stringify(namedEn)}`);
          }
          if (!summaryTxt.includes(`허용 대상 도메인: ${host}`) || !summaryTxt.includes(`Domains: ${host}`) || !stdout[0]?.includes(`Domains: ${host}`)) {
            return simWorldFailure(`${host} (${mode}): saved txt or stdout missing IT request`, summaryTxt);
          }
          checks += 1;
        }
      }

      // Run the actual standalone script against a local HTTPS proxy. Only the network is substituted.
      let missingReported = false;
      if (powerShellRuntime(() => false, () => { missingReported = true; }) !== undefined || !missingReported)
        return simWorldFailure('Missing PowerShell must be reported as not measured');
      const shell = powerShellRuntime((name) => spawnSync(name, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' }).status === 0,
        () => ctx.recorder.event('network-preflight-powershell-not-measured', { reason: 'PowerShell runtime unavailable' }));
      if (!shell) {
        // The kernel recognizes an absent executable as an infrastructure-unmeasured outcome.
        // Name an actually absent candidate so this cannot become a green product verdict.
        const missing = ['pwsh', 'powershell'].find(name => !Bun.which(name));
        if (missing) return simWorldFailure(`spawn ${missing} ENOENT`, 'PowerShell runtime unavailable');
        return simWorldFailure('PowerShell runtime unavailable', 'PowerShell executables did not start successfully');
      }
      {
      const psDir = join(ctx.universeRoot, `seed-${ctx.seed}`, 'powershell');
      mkdirSync(psDir, { recursive: true });
      const wrapper = join(psDir, 'invoke.ps1');
      writePs1File(wrapper, `$ErrorActionPreference = 'Stop'\n& $env:PREFLIGHT_SCRIPT -OutDir $env:PREFLIGHT_OUT\nexit $LASTEXITCODE\n`);
      const cert = join(psDir, 'cert.pem'), key = join(psDir, 'key.pem');
      const certResult = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', `subjectAltName=${ALL_EXPECTED_HOSTS.map(host => `DNS:${host}`).join(',')}`], { encoding: 'utf8' });
      if (certResult.status !== 0) return simWorldFailure(`PowerShell proxy expected local TLS certificate; observed ${certResult.stderr || certResult.error?.message}`);
      const proxyScript = join(psDir, 'proxy.cjs');
      // ps1-encoding: not-ps1 fixture proxy.cjs
      writeFileSync(proxyScript, `const net = require('node:net'), tls = require('node:tls'), fs = require('node:fs');
const [mode, key, cert] = process.argv.slice(2);
const context = tls.createSecureContext({key: fs.readFileSync(key), cert: fs.readFileSync(cert)});
const server = net.createServer(c => { let data = ''; c.on('data', function onData(chunk) {
 data += chunk; if (!data.includes('\\r\\n\\r\\n')) return; c.removeListener('data', onData);
 const host = data.split(' ')[1];
 if (host.startsWith('grant.elanous.ai:') && mode === 'blocked') { c.end('HTTP/1.1 407 Proxy Authentication Required\\r\\nContent-Length: 0\\r\\n\\r\\n'); return; }
 c.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
 const t = new tls.TLSSocket(c, {isServer: true, secureContext: context}); t.on('error', () => {}); t.once('data', () => setTimeout(() => t.end('HTTP/1.1 200 OK\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n'), host.startsWith('grant.elanous.ai:') && mode === 'slow' ? 3000 : 0));
 }); c.on('error', () => {}); }); server.listen(0, '127.0.0.1', () => console.log(server.address().port));`);
      for (const mode of ['blocked', 'slow', 'pass'] as const) {
        const outDir = join(psDir, mode); mkdirSync(outDir, { recursive: true });
        const proxy = spawn(process.execPath, [proxyScript, mode, key, cert], { stdio: ['ignore', 'pipe', 'pipe'] });
        try {
          const port = await new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('proxy startup timed out')), 10000);
            proxy.once('error', reject);
            proxy.stdout.once('data', (data) => { clearTimeout(timer); resolve(String(data).trim()); });
          });
          const env = { ...process.env, PREFLIGHT_SCRIPT: PS1, PREFLIGHT_OUT: outDir, HTTPS_PROXY: `http://127.0.0.1:${port}`, HTTP_PROXY: `http://127.0.0.1:${port}`, NO_PROXY: '', SSL_CERT_FILE: cert };
          // Async spawn is necessary: the local proxy must remain able to serve the child.
          const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
            const child = spawn(shell, ['-NoProfile', '-File', wrapper], { env }); let stdout = '', stderr = '';
            const timer = setTimeout(() => { child.kill(); reject(new Error('PowerShell report timed out')); }, 45000);
            child.stdout.on('data', (b) => { stdout += b; }); child.stderr.on('data', (b) => { stderr += b; });
            child.on('error', reject); child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
          });
          const expectedCode = mode === 'blocked' ? 1 : 0;
          if (result.code !== expectedCode) return simWorldFailure(`PowerShell ${mode}: expected exit ${expectedCode}; observed ${JSON.stringify(result)}`);
          const report: PreflightReport = JSON.parse(readFileSync(join(outDir, 'network-preflight.json'), 'utf8').replace(/^\uFEFF/, ''));
          const text = readFileSync(join(outDir, 'network-preflight.txt'), 'utf8').replace(/^\uFEFF/, '');
          const row = report.results.find(r => r.host === 'grant.elanous.ai');
          if (row?.status !== mode || report.results.some(r => r.host !== 'grant.elanous.ai' && r.status !== 'pass')) return simWorldFailure(`PowerShell ${mode}: expected grant ${mode} and other hosts pass; observed ${JSON.stringify(report.results.map(r => [r.host, r.status, r.reason]))}`);
          if (mode === 'pass') {
            if (report.itRequest || report.results.some(r => r.alternatives.length) || text.includes('고객 IT 요청 문안') || result.stdout.includes('Domains:')) return simWorldFailure(`PowerShell pass: expected no alternatives or IT text; observed ${JSON.stringify({ report, text, stdout: result.stdout })}`);
          } else {
            const usable = row.alternatives.filter(a => a.available).map(a => a.id);
            if (JSON.stringify(usable) !== JSON.stringify(EXPECTED_ALTERNATIVES['grant.elanous.ai'])) return simWorldFailure(`PowerShell ${mode}: expected the same usable alternatives as CLI; observed ${JSON.stringify(usable)}`);
            const ko = /허용 대상 도메인: ([^\r\n]*)/.exec(report.itRequest?.ko ?? '')?.[1];
            const en = /Domains: ([^\r\n]*)/.exec(report.itRequest?.en ?? '')?.[1];
            if (ko !== 'grant.elanous.ai' || en !== 'grant.elanous.ai' || !text.includes(report.itRequest!.ko) || !text.includes(report.itRequest!.en) || !result.stdout.includes(report.itRequest!.ko) || !result.stdout.includes(report.itRequest!.en)) return simWorldFailure(`PowerShell ${mode}: expected exact Korean and English IT request in report, file and stdout; observed ${JSON.stringify({ it: report.itRequest, text, stdout: result.stdout })}`);
            if (!text.includes('사용 가능')) return simWorldFailure(`PowerShell ${mode}: expected usable alternative in text; observed ${text}`);
          }
          checks += 1;
        } finally { proxy.kill(); }
      }

      }

      // Verify scripts/network-preflight.ps1 embeds the exact shared YAML policy and carries the same alternatives.
      const ps1 = readFileSync(PS1, 'utf8');
      const yamlText = readFileSync(join(ROOT, 'graphs/policies/network-preflight.yaml'), 'utf8');
      if (embed(ps1, yamlText) !== ps1) {
        return simWorldFailure('scripts/network-preflight.ps1 embedded policy is stale', 'run bun scripts/network-preflight-embed.ts');
      }
      const embeddedMatch = /\$policyJson = '([^\n]*)'/.exec(ps1);
      if (!embeddedMatch) {
        return simWorldFailure('scripts/network-preflight.ps1 missing $policyJson', 'missing $policyJson');
      }
      const embeddedPolicy = JSON.parse(embeddedMatch[1]!.replace(/''/g, "'")) as {
        targets: { id: string; host: string; alternatives: string[] }[];
      };
      for (const host of ALL_EXPECTED_HOSTS) {
        const target = embeddedPolicy.targets.find((t) => t.host === host);
        if (!target || target.alternatives.length === 0) {
          return simWorldFailure(`ps1 target ${host} has empty alternatives`, JSON.stringify(target ?? null));
        }
        if (host in EXPECTED_ALTERNATIVES && JSON.stringify(target.alternatives) !== JSON.stringify([...EXPECTED_ALTERNATIVES[host]!])) {
          return simWorldFailure(`ps1 target ${host} alternatives mismatch`, JSON.stringify(target.alternatives));
        }
      }
      checks += 1;

      ctx.recorder.event('desktop.promise-kept-network-preflight-check', {
        seed: ctx.seed,
        checkedTargets: Object.keys(EXPECTED_ALTERNATIVES),
        checks,
      });
      ctx.recorder.event('simkit.metric', { tasks: checks, completed: checks, hints: 0, calls: checks });
      return { ok: true };
    },
  },
];
