import { closeSync, constants, mkdirSync, openSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHqGate, FALLBACK_HQ_GATE_POLICY } from '../../../kit/hq-query-gate/index.js';
import { createWorkerRunner } from '../../../kit/hq-query-gate/worker-client.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48043', title: 'A queued work-next falls back as soon as the running walk times out',
  async run(ctx) {
    const failures: string[] = [];
    const home = join(ctx.universeRoot, 'gate-home');
    const state = join(home, '.elanous');
    const journal = join(state, 'els', 'journal.json');
    mkdirSync(dirname(journal), { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const oldConfig = getElanousConfigDirOverride(), oldConfigSource = getElanousConfigDirOverrideSource();
    process.env.ELANOUS_STATE_DIR = state;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    setElanousConfigDir(state, 'flag');
    const target = resolveGhTarget(undefined, liveGhTargetDeps());
    const slug = target.args[0] === '--repo' ? target.args[1] : null;
    const snapshot = snapshotPath(state, { slug, ...(target.cwd ? { cwd: target.cwd } : {}) });
    mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug, fetchedAt: Date.now(), prs: [], by: 1 }));
    let policy = { ...FALLBACK_HQ_GATE_POLICY, queryTimeoutMs: 10000 };
    const events: string[] = [];
    const runner = createWorkerRunner(() => policy, { log: e => events.push(e) });
    const gate = createHqGate({ policy: () => policy, run: (q, ms) => runner.run(q, ms), stateRoot: () => state });
    const url = 'http://127.0.0.1/hq/q?a=work&a=next&a=--json&seat=HAND-07';
    let fd: number | undefined, fifo = false;
    let server: ReturnType<typeof Bun.serve> | undefined;
    try {
      const normal = await gate.handle(new Request(url));
      const normalBody = await normal.text();
      if (normal.status !== 200 || !normal.headers.get('x-eln-source') || events.length !== 0)
        failures.push(`E1: normal work-next expected real gate 200 and no incident; observed status=${normal.status} source=${normal.headers.get('x-eln-source')} events=${events} body=${normalBody}`);
      runner.close();
      await new Promise<void>((resolve) => setImmediate(resolve));
      events.length = 0;
      policy = { ...policy, queryTimeoutMs: 4000 };
      const mk = Bun.spawnSync(['mkfifo', journal]);
      if (mk.exitCode !== 0) return simWorldFailure(`C1: expected FIFO setup exit 0, observed ${mk.exitCode}: ${mk.stderr.toString()}`);
      fifo = true;
      fd = openSync(journal, constants.O_RDWR | constants.O_NONBLOCK);
      const start = Date.now();
      const firstPromise = gate.handle(new Request(url)).then(async r => ({ status: r.status, body: await r.text(), at: Date.now() - start }));
      await new Promise(resolve => setTimeout(resolve, 2000));
      const secondStarted = Date.now() - start;
      const secondPromise = gate.handle(new Request(url.replace('HAND-07', 'HAND-08'))).then(async r => ({ status: r.status, body: await r.text(), at: Date.now() - start }));
      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      const incidents = events.filter(e => e === 'walk-timeout').length;
      const detail = `first=${JSON.stringify(first)} second=${JSON.stringify(second)} secondStarted=${secondStarted} incidents=${incidents}`;
      if (first.status !== 503 || !first.body.includes('no answer') || second.status !== 503 || !second.body.includes('walk busy') || second.at - first.at >= 400)
        failures.push(`C1: queued work-next expected 503 walk busy within 400ms of running timeout; observed ${detail}`);
      if (incidents !== 1 || second.status !== 503 || !second.body.includes('walk busy') || second.at - first.at >= 400)
        failures.push(`E1: stalled walk expected exactly 1 incident and queued work-next 503 walk busy within 400ms; observed ${detail}`);
      if (second.status !== 503 || !second.body.includes('walk busy') || second.at - first.at >= 400)
        failures.push(`U1: real hq.gate queued work-next expected prompt 503 fallback, observed ${detail}`);
      // Keep the worker blocked on the open FIFO, but let the real fallback CLI read the journal normally.
      unlinkSync(journal); fifo = false;
      const fallbackStatuses: number[] = [];
      server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async req => {
        const response = await gate.handle(req); fallbackStatuses.push(response.status); return response;
      } });
      const launcher = join(ctx.universeRoot, 'gate-launcher.sh');
      const fast = join(import.meta.dir, '../../../../bin/hq-fast.sh');
      const cli = join(import.meta.dir, '../../../../bin/elanous.mjs');
      writeFileSync(launcher, `#!/bin/sh\n. '${fast}'\nexec '${process.execPath}' '${cli}' "$@"\n`);
      const child = Bun.spawn(['/bin/sh', launcher, 'work', 'next', '--seat', 'HAND-09', '--json'], {
        cwd: ctx.universeRoot, env: { PATH: process.env.PATH, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HQ_GATE_URL: `http://127.0.0.1:${server.port}`, ELANOUS_HQ_WRAPPER_TRACE: '1' }, stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      let answer: { code?: number } | null = null;
      try { answer = JSON.parse(out); } catch { /* report malformed output below */ }
      if (fallbackStatuses.length !== 1 || fallbackStatuses[0] !== 503 || code !== 3 || answer?.code !== 3 || err.includes('eln: HQ gate'))
        failures.push(`E1: stalled gate expected one 503 and real CLI fallback exit 3 with JSON code 3; observed statuses=${fallbackStatuses} exit=${code} stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)}`);
      ctx.recorder.event('concurrent-work-next', { first, second, secondStarted, incidents, fallbackStatuses, fallbackExit: code });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally {
      server?.stop(true);
      if (fifo) unlinkSync(journal);
      if (fd !== undefined) { writeSync(fd, '{}'); closeSync(fd); }
      runner.close();
      if (oldConfig) setElanousConfigDir(oldConfig, oldConfigSource); else resetElanousConfigDir();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    }
  },
}];
