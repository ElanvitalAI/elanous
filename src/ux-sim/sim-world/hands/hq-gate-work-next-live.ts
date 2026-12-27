import { closeSync, constants, mkdirSync, openSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHqGate, FALLBACK_HQ_GATE_POLICY, liveHqGatePolicy } from '../../../kit/hq-query-gate/index.js';
import { createWorkerRunner } from '../../../kit/hq-query-gate/worker-client.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

/** A real worker reads a blocked external journal; the gate and launcher are the shipped implementations. */
export async function measureLiveGate(root: string, afterFallbackCheck?: (port: number) => void): Promise<string | undefined> {
  const home = join(root, 'gate-home');
  const state = join(home, '.elanous');
  const journal = join(state, 'els', 'journal.json');
  mkdirSync(dirname(journal), { recursive: true });
  const oldState = process.env.ELANOUS_STATE_DIR;
  const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const oldConfig = getElanousConfigDirOverride();
  const oldConfigSource = getElanousConfigDirOverrideSource();
  process.env.ELANOUS_STATE_DIR = state;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(state, 'flag');
  const target = resolveGhTarget(undefined, liveGhTargetDeps());
  const slug = target.args[0] === '--repo' ? target.args[1] : null;
  const snapshot = snapshotPath(state, { slug, ...(target.cwd ? { cwd: target.cwd } : {}) });
  mkdirSync(dirname(snapshot), { recursive: true });
  // The upstream GitHub input is an empty PR list, not a manufactured gate answer.
  writeFileSync(snapshot, JSON.stringify({ v: 1, slug, fetchedAt: Date.now(), prs: [], by: 1 }));
  const policy = { ...FALLBACK_HQ_GATE_POLICY, queryTimeoutMs: 4000 };
  const events: string[] = [];
  const runner = createWorkerRunner(() => policy, { log: e => events.push(e) });
  const gate = createHqGate({ policy: () => policy, run: (q, ms) => runner.run(q, ms), stateRoot: () => state });
  let fd: number | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let fifoPresent = false;
  try {
    const url = 'http://127.0.0.1/hq/q?a=work&a=next&a=--json&seat=HAND-07';
    const startNormal = Date.now();
    const normal = await gate.handle(new Request(url));
    const normalBody = await normal.text();
    const normalMs = Date.now() - startNormal;
    if (normal.status !== 200 || normal.headers.get('x-eln-source') === null || normalMs >= 4000 || events.length !== 0) return `normal work-next expected gate 200 under 4000ms and no timeout events; observed status=${normal.status} source=${normal.headers.get('x-eln-source')} elapsed=${normalMs} events=${events} body=${normalBody}`;
    // Force a new worker so the journal read occurs in the running walk, not a warmed cache.
    runner.close();
    const mk = Bun.spawnSync(['mkfifo', journal]);
    if (mk.exitCode !== 0) return `journal stall expected mkfifo exit 0; observed ${mk.exitCode}: ${mk.stderr.toString()}`;
    fifoPresent = true;
    fd = openSync(journal, constants.O_RDWR | constants.O_NONBLOCK);
    const firstStart = Date.now();
    const first = await gate.handle(new Request(url));
    const firstBody = await first.text();
    const firstMs = Date.now() - firstStart;
    if (first.status !== 503 || !firstBody.includes('no answer') || firstMs < 3500 || firstMs > 5500) return `stalled work-next expected timeout 503 near 4000ms; observed status=${first.status} elapsed=${firstMs} body=${firstBody}`;
    // Unlink only the name: the blocked worker retains its open FIFO, while the CLI can read normally.
    unlinkSync(journal); fifoPresent = false;
    const statuses: Array<{ status: number; ms: number; body: string; deadline: string | null }> = [];
    let hang = false;
    let hangReceived = 0;
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async req => {
      if (hang) { hangReceived = Date.now(); return new Promise<Response>(() => {}); }
      const at = Date.now();
      const response = await gate.handle(req);
      statuses.push({ status: response.status, ms: Date.now() - at, body: await response.clone().text(), deadline: req.headers.get('x-eln-deadline-ms') });
      return response;
    } });
    const launcher = join(root, 'gate-launcher.sh');
    const fast = join(import.meta.dir, '../../../../bin/hq-fast.sh');
    const cli = join(import.meta.dir, '../../../../bin/elanous.mjs');
    writeFileSync(launcher, `#!/bin/sh\n. '${fast}'\nexec '${process.execPath}' '${cli}' "$@"\n`);
    const fallbackStarted = Date.now();
    const child = Bun.spawn(['/bin/sh', launcher, 'work', 'next', '--seat', 'HAND-07', '--json'], {
      cwd: root, env: { PATH: process.env.PATH, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HQ_GATE_URL: `http://127.0.0.1:${server.port}`, ELANOUS_HQ_WRAPPER_TRACE: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const fallbackMs = Date.now() - fallbackStarted;
    const row = statuses[0];
    if (statuses.length !== 1 || row?.status !== 503 || !row.body.includes('walk busy') || row.ms >= 1000) return `busy gate expected one prompt 503 walk busy under 1000ms; observed ${JSON.stringify(statuses)}`;
    const sentDeadline = Number(row.deadline);
    if (!sentDeadline || sentDeadline <= fallbackStarted || sentDeadline > fallbackStarted + liveHqGatePolicy().queryTimeoutMs) return `gate deadline expected an absolute deadline within ${liveHqGatePolicy().queryTimeoutMs}ms of start ${fallbackStarted}, observed ${row.deadline}`;
    let answer: unknown;
    try { answer = JSON.parse(out); } catch { answer = null; }
    if (code !== 3 || (answer as { code?: number } | null)?.code !== 3 || err.includes('eln: HQ gate')) return `CLI fallback expected real work-next exit 3 with JSON code 3 and no gate-answer trace; observed exit=${code} stdout=${out} stderr=${err}`;
    const incidents = events.filter(e => e === 'walk-timeout').length;
    if (incidents !== 1) return `stalled walk expected exactly 1 timeout event; observed ${incidents} events=${events}`;
    // Keep using the installed entry while the same walk is stopped; count actual fallbacks.
    let fallbackUses = 1;
    for (let i = 0; i < 2; i++) {
      const repeated = Bun.spawn(['/bin/sh', launcher, 'work', 'next', '--seat', 'HAND-07', '--json'], {
        cwd: root, env: { PATH: process.env.PATH, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HQ_GATE_URL: `http://127.0.0.1:${server.port}`, ELANOUS_HQ_WRAPPER_TRACE: '1' }, stdout: 'pipe', stderr: 'pipe',
      });
      const repeatedGuard = setTimeout(() => repeated.kill(), 15_000);
      let repeatedOut: string, repeatedErr: string, repeatedCode: number;
      try { [repeatedOut, repeatedErr, repeatedCode] = await Promise.all([new Response(repeated.stdout).text(), new Response(repeated.stderr).text(), repeated.exited]); }
      finally { clearTimeout(repeatedGuard); }
      let repeatedAnswer: { code?: number } | null;
      try { repeatedAnswer = JSON.parse(repeatedOut); } catch { repeatedAnswer = null; }
      if (repeatedCode !== 3 || repeatedAnswer?.code !== 3 || repeatedErr.includes('eln: HQ gate')) return `repeated fallback expected CLI exit 3; observed exit=${repeatedCode} stdout=${repeatedOut} stderr=${repeatedErr}`;
      fallbackUses++;
    }
    const busyRows = statuses.slice(1);
    if (fallbackUses !== 3 || busyRows.length !== 2 || busyRows.some(r => r.status !== 503 || !r.body.includes('walk busy') || r.ms >= 1000) || events.filter(e => e === 'walk-timeout').length !== 1) return `stopped walk expected 3 fallbacks, 2 further prompt busy responses and 1 incident; observed fallbacks=${fallbackUses} statuses=${JSON.stringify(statuses)} events=${events}`;
    if (server.port === undefined) return 'fallback gate expected a TCP port, but the server has none';
    afterFallbackCheck?.(server.port);
    // Measure process startup separately, without running a CLI command or skipping the hung gate.
    const startupAt = Date.now();
    const startup = Bun.spawn([process.execPath, '-e', 'process.stdout.write("started")'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    const [startupOut, startupErr, startupCode] = await Promise.all([new Response(startup.stdout).text(), new Response(startup.stderr).text(), startup.exited]);
    const startupMs = Date.now() - startupAt;
    if (startupCode !== 0 || startupOut !== 'started') return `process startup expected exit 0 and started, observed exit ${startupCode} stdout ${JSON.stringify(startupOut)} stderr ${JSON.stringify(startupErr)}`;
    // Exercise the installed launcher end-to-end when HTTP itself stops answering.
    hang = true;
    const started = Date.now();
    const hung = Bun.spawn(['/bin/sh', launcher, 'work', 'next', '--seat', 'HAND-07', '--json'], {
      cwd: root, env: { PATH: process.env.PATH, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HQ_GATE_URL: `http://127.0.0.1:${server.port}`, ELANOUS_HQ_WRAPPER_TRACE: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const guard = setTimeout(() => hung.kill(), 15_000);
    let hungOut: string, hungErr: string, hungCode: number;
    try { [hungOut, hungErr, hungCode] = await Promise.all([new Response(hung.stdout).text(), new Response(hung.stderr).text(), hung.exited]); }
    finally { clearTimeout(guard); }
    const elapsed = Date.now() - started;
    const budget = liveHqGatePolicy().queryTimeoutMs;
    if (elapsed > budget) return `hanging gate expected complete fallback within ${budget}ms, observed ${elapsed}ms (exit ${hungCode}); startup=${startupMs}ms, prompt-503 fallback=${fallbackMs}ms, hung-start=${started}, gate-received=${hangReceived}, hung-exit=${started + elapsed}`;
    const comparable = (text: string) => {
      try { const row = JSON.parse(text); if (row.prFacts) delete row.prFacts.note; return JSON.stringify(row); }
      catch { return text; }
    };
    if (hungCode !== code || comparable(hungOut) !== comparable(out)) return `hanging gate expected the direct fallback exit ${code} and stdout ${JSON.stringify(out)}, observed exit ${hungCode} and stdout ${JSON.stringify(hungOut)} stderr ${JSON.stringify(hungErr)}`;
    return undefined;
  } finally {
    server?.stop(true);
    if (fifoPresent) unlinkSync(journal);
    if (fd !== undefined) { writeSync(fd, '{}'); closeSync(fd); }
    runner.close();
    if (oldConfig) setElanousConfigDir(oldConfig, oldConfigSource); else resetElanousConfigDir();
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
  }
}
