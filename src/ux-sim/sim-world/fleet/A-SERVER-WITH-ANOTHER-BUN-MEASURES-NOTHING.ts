// Real readiness policy and judge; the probe answers represent an old server.
import { judgeReadiness, loadReadinessPolicy, probeScript, readinessBlocks, readinessReplaceOf, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { keptBun, moveServerBun, serverBunPolicy } from '../../../kit/server-bun/index.js';
import { liveApply, repairs } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { sweepReadiness, type HostSweepResult, type SshPort } from '../../../kit/host-readiness/live.js';
import { mainWithServerBun } from '../../../land-graph/train/main-server-bun.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SERVER-WITH-ANOTHER-BUN-MEASURES-NOTHING',
  title: 'A server with another Bun measures nothing',
  async run(ctx) {
    const policy = loadReadinessPolicy();
    const script = probeScript(policy);
    const old = judgeReadiness({ epoch: '1', bun: '1.4.2', server_bun: '1.4.2' }, policy, 0);
    const check = old.checks.find(c => String(c.id) === 'server_bun');
    const ok = script.includes('server_bun=') && !!check && check.required && !check.ok
      && check.value.includes('1.4.2') && check.value.includes('1.5.0');
    if (!ok) return { ok: false, diff: `Expected required server_bun mismatch 1.4.2 versus 1.5.0; got ${JSON.stringify(check)}` };
    const host: HostFact = { host: 'spot-old', source: 'ledger', state: 'active', hq: false, paid: true, paidApproved: true, tags: ['billing:spot'], roles: ['gate'],
      health: 'healthy', priority: 1, ncpu: 8, note: null };
    const result: HostSweepResult = { host: host.host, kind: 'relay', measuredAt: '2026-12-28T12:00:00.000Z', why: 'server_bun',
      outcome: 'not-ready', failed: ['server_bun'], passed: ['ssh', 'tailnet'], checks: old.checks };
    const actions = repairs(host, result);
    ctx.recorder.event('old-bun-readiness', { ok, check, actions });
    if (!actions.includes('server-bun')) return { ok: false, diff: `Expected server-bun repair after mismatch, got ${JSON.stringify(actions)}` };
    let version = '1.4.2', calls = 0, row: ReadinessRow | undefined;
    const now = new Date('2026-12-28T12:00:00Z');
    const probes = () => ['os=Linux', 'arch=aarch64', `bun=${version}`, `server_bun=${version}`, 'node=v25.8.2',
      'git=git version 2.43.0', 'tailnet=ok', 'repo=/work', 'modules=/work', 'native=ok', 'pty_spawn=ok',
      `disk_free_kb=${200 * 1048576}`, `root_free_kb=${300 * 1048576}`, `mem_total_kb=${32 * 1048576}`, `epoch=${+now / 1000}`].join('\n');
    const ssh: SshPort = async () => ({ status: 0, stdout: probes(), stderr: '', startMs: +now, endMs: +now });
    const spot = host;
    const before = readinessBlocks({ ...spot, readiness: { verdict: 'not-ready', at: now.toISOString(), failed: ['server_bun'] } }, 'test-run', policy, null);
    if (!before) return { ok: false, diff: 'Old server was admitted before its repair.' };
    const report = await sweepReadiness({ policy, done: null, hosts: [spot], ssh, now: () => now,
      apply: async action => { if (action === 'server-bun') { calls++; version = '1.5.0'; return true; } return false; },
      writeRows: rows => { row = rows[0]?.row; return rows.length; } });
    const blocked = readinessBlocks({ ...spot, readiness: row }, 'test-run', policy, null);
    if (calls !== 1 || version !== '1.5.0' || blocked || row?.verdict !== 'ready')
      return { ok: false, diff: `Expected repaired ready server admitted after sweep: ${JSON.stringify({ calls, version, blocked, row, report: report.results })}` };
    const asked: string[] = [];
    const main = await mainWithServerBun(['old', 'ready'], async name => {
      asked.push(name);
      return name === 'old'
        ? { result: { verdict: 'red', detail: 'source is not a string', measuredHost: name }, run: { rc: 1, out: 'source is not a string' } }
        : { result: { verdict: 'green', detail: 'ok', measuredHost: name }, run: { rc: 0, out: 'ok' } };
    }, async name => name === 'old' ? '1.4.2' : '1.5.0', policy.serverBunVersion);
    if (asked.join(',') !== 'ready' || main?.rc !== 0) return { ok: false, diff: `Expected only the ready server to be asked: ${JSON.stringify({ asked, main })}` };
    // A fake download supplies a corrupted executable; the real installer checks the pinned digest.
    version = '1.4.2'; let badRow: ReadinessRow | undefined; let tries = 0;
    const home = join(ctx.universeRoot, 'bad-machine'), root = join(ctx.universeRoot, 'package');
    const live = join(home, '.bun/bin/bun');
    const oldFile = '#!/bin/sh\necho 1.4.2\n';
    const expected = '#!/bin/sh\necho 1.5.0\n';
    mkdirSync(dirname(live), { recursive: true }); writeFileSync(live, oldFile, { mode: 0o755 });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    const digest = createHash('sha256').update(expected).digest('hex');
    writeFileSync(join(root, 'graphs/policies/server-bun.yaml'), `version: 1.5.0\ncheck: none\nsha256:\n  1.5.0: { ${process.platform}-${process.arch}: ${digest} }\n`);
    const run = (file: string, args: string[]) => {
      if (file === 'bash') {
        const downloaded = keptBun(home, '1.5.0'); mkdirSync(dirname(downloaded), { recursive: true });
        writeFileSync(downloaded, expected + '# corrupted download\n', { mode: 0o755 });
        return { status: 0, stdout: '' };
      }
      const r = spawnSync(file, args, { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout ?? '' };
    };
    for (let i = 0; i < policy.serverBunRepairFailuresBeforeReplace; i++) {
      await sweepReadiness({ policy, done: null, hosts: [{ ...spot, readiness: badRow }], ssh, now: () => now,
        apply: async action => {
          if (action !== 'server-bun') return false;
          tries++;
          const move = moveServerBun(root, { home, stateRoot: join(home, 'state'), run });
          return move.outcome === 'moved';
        },
        writeRows: rows => { badRow = rows[0]?.row; return rows.length; } });
    }
    const replacement = readinessReplaceOf([{ ...spot, readiness: badRow }], null, loadReadinessContract(), +now);
    if (readFileSync(live, 'utf8') !== oldFile || version !== '1.4.2' || tries !== policy.serverBunRepairFailuresBeforeReplace || !readinessBlocks({ ...spot, readiness: badRow }, 'test-run', policy, null) || !replacement[spot.host]?.includes('server_bun'))
      return { ok: false, diff: `Expected failed Bun repair held and handed to guardian: ${JSON.stringify({ version, tries, badRow, replacement })}` };
    ctx.recorder.event('server-bun-guardian-replace', { host: spot.host, reason: replacement[spot.host] });
    // NEW-SPOT-HAS-OUR-BUN (12-29): a new spot starts from an older image, with an older checkout and nothing of this repair in it. The real
    // command runs there as the shell of the host would run it; only the download is replaced, by the pinned file, by an altered one, and by one the installed elanous does not start with.
    const pin = serverBunPolicy().version;
    for (const file of ['altered', 'elanous does not start', 'official'] as const) {
      const altered = file === 'altered', good = file === 'official';
      const fresh = join(ctx.universeRoot, `new-spot-${file.replaceAll(' ', '-')}`), bun = join(fresh, '.bun/bin/bun'), kept = keptBun(fresh, pin), tools = join(fresh, 'tools');
      for (const d of [dirname(bun), dirname(kept), tools, join(fresh, 'source/elanous-agent/.git'), join(fresh, '.local/share/elanous/current/node_modules/elanous/bin')]) mkdirSync(d, { recursive: true });
      writeFileSync(bun, oldFile, { mode: 0o755 }); writeFileSync(kept, `#!/bin/sh\necho ${pin}\n[ "$1" = --version ] || exit ${good || altered ? 0 : 1}\n`, { mode: 0o755 });
      writeFileSync(join(fresh, '.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs'), '');
      writeFileSync(join(tools, 'curl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const official = serverBunPolicy().sums(pin, 'linux-x64')!, sum = altered ? official.replace(/./gu, '0') : official;
      writeFileSync(join(tools, 'sha256sum'), `#!/bin/sh\necho "${sum}  $1"\n`, { mode: 0o755 });
      writeFileSync(join(tools, 'uname'), '#!/bin/sh\necho Linux x86_64\n', { mode: 0o755 });
      const there: SshPort = async (_host, script) => {
        const r = spawnSync('bash', ['-c', script], { cwd: fresh, encoding: 'utf8', env: { HOME: fresh, PATH: `${tools}:/usr/bin:/bin`, NODE_ENV: 'test' } });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', startMs: +now, endMs: +now };
      };
      const repaired = await liveApply(policy, there)('server-bun', { ...spot, host: 'spot-new' }, ['server_bun']);
      const has = spawnSync(bun, ['--version'], { encoding: 'utf8' }).stdout.trim();
      ctx.recorder.event('new-spot-bun', { file, repaired, has });
      if (repaired !== good || has !== (good ? pin : '1.4.2') || (good && !existsSync(keptBun(fresh, '1.4.2'))))
        return { ok: false, diff: `Expected ${good ? 'a new spot with an old checkout to get our Bun' : `the old Bun to stay (${file})`}: ${JSON.stringify({ repaired, has })}` };
    }
    return { ok: true };
  },
}];
