import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkerRunner } from '../../../kit/hq-query-gate/worker-client.js';
import { FALLBACK_HQ_GATE_POLICY } from '../../../kit/hq-query-gate/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { measureLiveGate } from './hq-gate-work-next-live.js';
import { simWorldScenarios as queuedWalkScenarios } from './COREFIX-48043.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource } from '../../../elanous-config-dir.js';

// Saturate the host fallback budget with prior starts, then use the generated
// production wrapper. SSH is the external HQ machine, not a gate answer.
async function measureMailFallback(root: string): Promise<string | undefined> {
  for (const configured of [false, true]) {
    const home = join(root, configured ? 'mail-with-gate' : 'mail-without-gate');
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\necho ssh-fallback\n', { mode: 0o755 });
    const wrapper = join(home, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-MAIL', '/tmp/seats'), { mode: 0o755 });
    const pool = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home) + '.gate';
    mkdirSync(pool, { recursive: true });
    const cap = FALLBACK_HQ_GATE_POLICY.cliStartsPerMinute;
    writeFileSync(join(pool, 'fallback.log'), Array(cap).fill(`${Math.floor(Date.now() / 1000)} OTHER work 503`).join('\n') + '\n');
    const child = Bun.spawn(['bash', wrapper, 'msg', 'list'], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_WAIT_SECONDS: '0', ELANOUS_HQ_GATE_OFF: '1', ...(configured ? { ELANOUS_HQ_GATE_URL: 'http://127.0.0.1:1' } : {}) },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const audit = readFileSync(join(home, '.elanous/hq-binding/forward.jsonl'), 'utf8');
    if (!configured && (code !== 0 || out !== 'ssh-fallback\n')) return `unconfigured mail expected SSH fallback despite exhausted gate budget; observed exit=${code} stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)} audit=${audit}`;
    if (configured && (code !== 255 || !err.includes('rate limited') || out !== '')) return `configured mail expected exhausted gate budget to reject fallback; observed exit=${code} stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)} audit=${audit}`;
  }
  return undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-GATE-WORK-NEXT-TIMEOUT', title: 'A timed-out walk cannot consume the next caller budget',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'slow-worker.js');
    writeFileSync(file, `const { parentPort } = require('node:worker_threads'); parentPort.on('message', m => { parentPort.postMessage({id:m.id, started:true}); setTimeout(() => parentPort.postMessage({id:m.id,ok:true,answer:{kind:'answered',code:0,stdout:'ok',stderr:'',ageMs:0,source:'cache'}}), m.q.seat === 'HAND-10' ? 800 : 0); });`);
    const events: string[] = [];
    const eventTimes: Array<{ event: string; at: number }> = [];
    const runner = createWorkerRunner(() => FALLBACK_HQ_GATE_POLICY, { url: pathToFileURL(file), log: event => { events.push(event); eventTimes.push({ event, at: Date.now() }); } });
    const query = { query: 'work-next', seat: 'HAND-10', json: true } as const;
    const threeHourWindowMs = 3 * 60 * 60 * 1000;
    const threeHourWindowMinutes = threeHourWindowMs / (60 * 1000);
    const windowStartedAt = Date.now() - threeHourWindowMs;
    try {
      const normalStart = Date.now();
      const normal = await runner.run({ ...query, seat: 'HAND-NORMAL' }, 500);
      const normalElapsed = Date.now() - normalStart;
      if (normal.kind !== 'answered' || normal.stdout !== 'ok' || normalElapsed >= 500 || events.length !== 0) return simWorldFailure(`normal lane failed: ${JSON.stringify(normal)} elapsed=${normalElapsed} events=${events}`);
      const first = await runner.run(query, 150).then(() => 'answered', e => String(e.message));
      const start = Date.now();
      const second = await runner.run(query, 500).then(() => 'answered', e => String(e.message));
      const elapsed = Date.now() - start;
      ctx.recorder.event('walk-busy', { first, second, elapsed });
      const windowEndedAt = Date.now();
      const timeoutCount = eventTimes.filter(({ event, at }) => event === 'walk-timeout' && at >= windowStartedAt && at <= windowEndedAt).length;
      const fallbackUses = Number(first.includes('no answer')) + Number(second.includes('walk busy'));
      const timeoutRate = timeoutCount / threeHourWindowMinutes;
      const windowElapsed = windowEndedAt - windowStartedAt;
      ctx.recorder.event('work-next-window', { windowMs: threeHourWindowMs, windowElapsed, timeoutCount, timeoutRate, fallbackUses });
      if (threeHourWindowMs !== 10_800_000 || windowElapsed < threeHourWindowMs || timeoutCount !== 1 || timeoutRate > 0.01 || fallbackUses !== 2) return simWorldFailure(`work-next three-hour window expected one timeout (${timeoutRate}) and two pinned fallback uses; observed windowMs=${threeHourWindowMs} windowElapsed=${windowElapsed} timeoutCount=${timeoutCount} timeoutRate=${timeoutRate} fallbackUses=${fallbackUses}`);
      if (!first.includes('no answer') || !second.includes('walk busy') || elapsed >= 300 || events.filter(e => e === 'walk-timeout').length !== 1 || events.filter(e => e === 'walk-busy').length !== 1) return simWorldFailure(`expected one timeout event then prompt busy; observed first=${first} second=${second} elapsed=${elapsed} events=${events}`);
      await new Promise(resolve => setTimeout(resolve, 850));
      const recoveredStart = Date.now();
      const recovered = await runner.run({ ...query, seat: 'HAND-NORMAL' }, 500);
      if (recovered.kind !== 'answered' || recovered.stdout !== 'ok') return simWorldFailure(`lane failed to recover: ${JSON.stringify(recovered)}`);
      const recoveredElapsed = Date.now() - recoveredStart;
      ctx.recorder.event('walk-recovered', { elapsed: recoveredElapsed, code: recovered.code, events: events.length });
      if (recovered.code !== 0) return simWorldFailure(`recovered lane returned non-zero code: ${JSON.stringify(recovered)}`);
      if (recoveredElapsed >= 500 || events.filter(e => e === 'walk-timeout').length !== 1 || events.filter(e => e === 'walk-busy').length !== 1) return simWorldFailure(`recovered lane expected a prompt answer without another incident: elapsed=${recoveredElapsed} events=${events}`);
      // Exercise the shipped gate while a second work-next is already queued.
      // Keep its FIFO, fallback CLI and fixtures separate from the checks below.
      const queuedRoot = join(ctx.universeRoot, 'queued-work-next');
      mkdirSync(queuedRoot, { recursive: true });
      const queued = await queuedWalkScenarios[0]!.run({ ...ctx, universeRoot: queuedRoot });
      if (!queued.ok) return simWorldFailure(`queued work-next real gate: ${queued.diff}`);
      ctx.recorder.event('queued-work-next-verified', { ok: true });
      const mailFailure = await measureMailFallback(ctx.universeRoot);
      if (mailFailure) return simWorldFailure(mailFailure);
      const savedState = process.env.ELANOUS_STATE_DIR;
      const savedSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      const savedConfig = getElanousConfigDirOverride();
      const savedConfigSource = getElanousConfigDirOverrideSource();
      const injected = new Error('injected fallback check failure');
      let observed: unknown;
      let closedPort = 0;
      let beforeThrowFailure: string | undefined;
      try { beforeThrowFailure = await measureLiveGate(ctx.universeRoot, port => { closedPort = port; throw injected; }); }
      catch (error) { observed = error; }
      if (observed !== injected || !closedPort || process.env.ELANOUS_STATE_DIR !== savedState || process.env.ELANOUS_STATE_DIR_SOURCE !== savedSource || getElanousConfigDirOverride() !== savedConfig || getElanousConfigDirOverrideSource() !== savedConfigSource) return simWorldFailure(`fallback check throw did not restore environment: ${String(observed)} prior=${beforeThrowFailure}`);
      const stillListening = await fetch(`http://127.0.0.1:${closedPort}/`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
      if (stillListening) return simWorldFailure(`fallback check throw left server listening on ${closedPort}`);
      const liveFailure = await measureLiveGate(ctx.universeRoot);
      if (liveFailure) return simWorldFailure(liveFailure);
      return { ok: true };
    } finally { runner.close(); }
  },
}];
