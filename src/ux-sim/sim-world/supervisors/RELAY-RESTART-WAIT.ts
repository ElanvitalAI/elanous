import { createServer } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { residentPolicy } from '../../../llm/brain-relay/resident.js';
import type { SimWorldScenario } from '../types.js';

const SHIPPED_WAIT_MS = 150_000;

const refused = (code: string) => () => Response.json({ error: { code, status: 503, retryable: false } }, { status: 503 });
const gone = (): Response => { throw new Error('connection refused'); };
const answer = () => new Response(
  [{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: 'answer' } }, { done: {} }]
    .map(f => JSON.stringify(f)).join('\n'),
  { headers: { 'content-type': 'application/x-ndjson' } },
);

function makeBody(replies: (() => Response)[], mayPay = false, endedKey = false) {
  let asked = 0;
  let clock = 0;
  const paid: string[] = [];
  const other = {
    name: 'openrouter',
    defaultModel: 'm',
    available: () => true,
    async *chat() { paid.push('turn'); yield 'paid'; },
  };
  const provider = makeHqRelayProvider('agy', {
    url: () => 'http://100.64.0.9:7841',
    token: () => 't',
    capsuleBase: () => 'c',
    log() {},
    now: () => clock,
    sleep: async ms => { clock += ms; },
    fetch: (async () => replies[Math.min(asked++, replies.length - 1)]!()) as unknown as typeof fetch,
    fallback: async () => {
      if (endedKey) throw new Error('openrouter_api_key lease ended');
      return { provider: other, model: 'm' };
    },
    mayPay: () => mayPay,
  });
  const run = async () => {
    let out = '';
    for await (const e of provider.streamChat!([{ role: 'user', content: 'x' }], {})) {
      if (e.type === 'text') out += e.delta;
    }
    return out;
  };
  return { run, asked: () => asked, clock: () => clock, paid };
}

function requireChildStreams(child: ChildProcess): asserts child is ChildProcess & { stdout: Readable; stderr: Readable } {
  if (!child.stdout || !child.stderr) {
    const missing = !child.stdout ? 'stdout' : 'stderr';
    child.kill();
    throw new Error(`child ${missing} is unavailable`);
  }
}

// The peer is outside the product; the child is the shipped CLI, not a constructed provider.
export async function cliRestart(universeRoot: string, missing?: 'stdout' | 'stderr') {
  const seen: { kind: string; at: number; backend?: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const attempt = seen.length;
    const kind = attempt < 2 ? 'draining' : attempt < 4 ? 'unreachable' : 'served';
    seen.push({ kind, at: Date.now(), backend: body.backend });
    if (kind === 'draining') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'draining', status: 503, retryable: false } }));
    } else if (kind === 'unreachable') {
      req.socket.destroy();
    } else {
      const last = body.messages.at(-1);
      const result = Array.isArray(last?.content) ? last.content.find((v: { type: string }) => v.type === 'tool_result')?.content : undefined;
      const event = result === undefined
        ? { type: 'tool_call', id: 'probe', name: 'RunShell', args: { command: 'pwd' } }
        : { type: 'text', delta: String(result) };
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.end([{ admitted: { backend: 'agy', ref: 'agy:sim' } }, { event }, { done: {} }].map(frame => JSON.stringify(frame)).join('\n'));
    }
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no listening address');
    const env = {
      NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: universeRoot, ELANOUS_STATE_DIR: universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${address.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-token',
      ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: '',
    };
    const child = spawnElanous(['brain', 'relay', 'try', 'agy', '--cwd', universeRoot, '--prompt', 'Run pwd and answer with its result.', '--json'], { stateDir: universeRoot, env, stdio: ['ignore', missing === 'stdout' ? 'ignore' : 'pipe', missing === 'stderr' ? 'ignore' : 'pipe'] });
    requireChildStreams(child);
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', s => { stdout += s; });
    child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
    const timer = setTimeout(() => child.kill(), 30_000);
    const code = await new Promise<number | null>((ok, fail) => { child.once('error', fail); child.once('close', ok); }).finally(() => clearTimeout(timer));
    let result: { ok?: boolean; provider?: string; answer?: string; toolRuns?: { command: string; out: string; exit: number }[] } | undefined;
    try { result = JSON.parse(stdout.trim().split('\n').at(-1)!); } catch { /* report raw output */ }
    return { code, stdout, stderr, result, seen };
  } finally {
    await new Promise<void>(ok => server.close(() => ok()));
  }
}

// The first response is cut after sending a text delta. The next requests are the shipped
// client's re-request and tool turn; only the relay peer is synthetic.
async function cliCutStream(universeRoot: string) {
  const seen: { kind: string; body: any }[] = [];
  let cutSent = false;
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const attempt = seen.length;
      const kind = attempt === 0 ? 'cut' : attempt === 1 ? 'tool' : 'served';
      seen.push({ kind, body });
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (kind === 'cut') {
        cutSent = true;
        res.write(JSON.stringify({ admitted: { backend: 'agy', ref: 'agy:cut' } }) + '\n');
        res.write(JSON.stringify({ event: { type: 'text', delta: 'partial-' } }) + '\n');
        // End after a partial, valid NDJSON response: the missing `done` frame is the
        // in-progress stream interruption and makes the shipped client re-request it.
        setTimeout(() => res.end(), 1);
        return;
      }
      const last = body.messages.at(-1);
      const result = Array.isArray(last?.content)
        ? last.content.find((v: { type: string }) => v.type === 'tool_result')?.content
        : undefined;
      const event = kind === 'tool'
        ? { type: 'tool_call', id: 'cut-probe', name: 'RunShell', args: { command: 'pwd' } }
        : { type: 'text', delta: String(result) };
      res.end([{ admitted: { backend: 'agy', ref: 'agy:sim' } }, { event }, { done: {} }].map(frame => JSON.stringify(frame)).join('\n'));
    } catch { res.destroy(); }
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no listening address');
    const env = {
      NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: universeRoot, ELANOUS_STATE_DIR: universeRoot,
      ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${address.port}`,
      ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-token', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: '',
    };
    const child = spawnElanous(['brain', 'relay', 'try', 'agy', '--cwd', universeRoot, '--prompt', 'Run pwd and answer with its result.', '--json'], {
      stateDir: universeRoot, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    requireChildStreams(child);
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', s => { stdout += s; });
    child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
    const timer = setTimeout(() => child.kill(), 30_000);
    const code = await new Promise<number | null>((ok, fail) => { child.once('error', fail); child.once('close', ok); }).finally(() => clearTimeout(timer));
    let result: { ok?: boolean; provider?: string; answer?: string; toolRuns?: { command: string; out: string; exit: number }[] } | undefined;
    try { result = JSON.parse(stdout.trim().split('\n').at(-1)!); } catch { /* report raw output */ }
    return { code, result, stderr: stderr.slice(-500), seen, cutSent };
  } finally {
    await new Promise<void>(ok => server.close(() => ok()));
  }
}

type Fault = 'draining' | 'unreachable';
type Row = { part: string; event: readonly (Fault | 'served')[]; expect: 'answer' | Fault; elapsed?: number; expired?: boolean };

// Only the clock and the HTTP peer are simulated. The process still enters the shipped CLI.
async function runRow(root: string, row: Row) {
  const rowRoot = join(root, row.part.replace('.', '-'));
  mkdirSync(rowRoot, { recursive: true });
  const home = realpathSync(rowRoot);
  const clock = join(home, 'clock.mjs');
  const bin = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
  const clockRecord = join(home, 'clock.txt');
  writeFileSync(clock, `import { writeFileSync } from 'node:fs';
const realNow=Date.now.bind(Date), realTimer=globalThis.setTimeout; let elapsed=0;
Date.now=()=>realNow()+elapsed;
globalThis.setTimeout=(fn,ms,...args)=>ms===3000 ? realTimer(()=>{elapsed+=3000; writeFileSync(${JSON.stringify(clockRecord)}, String(elapsed)); fn(...args)},1) : realTimer(fn,ms,...args);
await import(${JSON.stringify(bin)});`);
  if (row.expired) {
    const dir = join(home, 'secrets-lease', 'meta');
    mkdirSync(dir, { recursive: true });
    const copies = join(home, 'secrets-lease', 'copies');
    mkdirSync(copies, { recursive: true });
    const copyPath = join(copies, 'openrouter_api_key');
    writeFileSync(copyPath, 'expired-synthetic-key', { mode: 0o600 });
    writeFileSync(join(dir, 'openrouter_api_key.json'), JSON.stringify({ format: 'elanous-static-lease-copy/v1', leaseId: 'sim-expired', kind: 'static', id: 'openrouter', cacheName: 'openrouter_api_key', target: 'sim', issuedAt: '2020-01-01T00:00:00Z', expiresAt: '2020-01-02T00:00:00Z', copyPath }), { mode: 0o600 });
  }
  const requests: { kind: string; body: any }[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const i = requests.length;
      const kind = i === 0 ? 'tool' : row.event[Math.min(i - 1, row.event.length - 1)] ?? 'served';
      requests.push({ kind, body });
      if (kind === 'draining') { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'draining', status: 503, retryable: false } })); return; }
      if (kind === 'unreachable') { req.socket.destroy(); return; }
      const last = body.messages.at(-1);
      const result = Array.isArray(last?.content) ? last.content.find((v: { type: string }) => v.type === 'tool_result')?.content : undefined;
      const event = kind === 'tool' ? { type: 'tool_call', id: 'probe', name: 'RunShell', args: { command: 'pwd' } } : { type: 'text', delta: String(result) };
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.end([{ admitted: { backend: 'agy', ref: 'agy:sim' } }, { event }, { done: {} }].map(frame => JSON.stringify(frame)).join('\n'));
    } catch { res.destroy(); }
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no listening address');
    const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: home, ELANOUS_KEY_CACHE_DIR: join(home, 'cache'), ELANOUS_STATE_DIR: home, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${address.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-token', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: row.expired ? 'synthetic-unknown-model' : '', ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODE: 'real' };
    const child = spawnElanous(['brain', 'relay', 'try', 'agy', '--cwd', home, '--prompt', 'Run pwd and answer with its result.', '--json'], { bin: clock, stateDir: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
    requireChildStreams(child);
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', s => { stdout += s; });
    child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
    const timer = setTimeout(() => child.kill(), 60_000);
    const code = await new Promise<number | null>((ok, fail) => { child.once('error', fail); child.once('close', ok); }).finally(() => clearTimeout(timer));
    let result: any;
    try { result = JSON.parse(stdout.trim().split('\n').at(-1)!); } catch { /* report raw output */ }
    const retries = requests.slice(1);
    const sameTurn = retries.length > 0 && retries.every(r => r.body.backend === 'agy' && r.body.capsule === retries[0]!.body.capsule && r.body.conversation === retries[0]!.body.conversation && JSON.stringify(r.body.messages) === JSON.stringify(retries[0]!.body.messages));
    const policyMs = Math.max(150_000, liveRelayPolicy().policy.bodyFullWaitSec * 1000);
    let elapsed = 0;
    try { elapsed = Number(readFileSync(clockRecord, 'utf8')); } catch { /* no sleeps */ }
    return { code, result, stderr: stderr.slice(-500), kinds: requests.map(r => r.kind), sameTurn, policyMs, elapsed, home };
  } finally { await new Promise<void>(ok => server.close(() => ok())); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-RESTART-WAIT',
  title: 'A body with no other brain waits out relay drain/unreachable and continues on the new relay',
  async run(ctx) {
    const rows: Row[] = [
      { part: 'C1.1 draining resumes', event: [...Array<Fault>(104).fill('draining'), 'served'], expect: 'answer', elapsed: 156_000 },
      { part: 'C1.2 unreachable resumes', event: ['unreachable', 'unreachable', 'served'], expect: 'answer', elapsed: 6_000 },
      { part: 'E1.1 draining until deadline', event: ['draining'], expect: 'draining' },
      { part: 'E1.2 unreachable until deadline', event: ['unreachable'], expect: 'unreachable' },
      { part: 'U1.1 single brain replacement', event: ['draining', 'draining', 'unreachable', 'unreachable', 'served'], expect: 'answer', elapsed: 9_000 },
      { part: 'U1.2 expired spare replacement', event: ['draining', 'draining', 'unreachable', 'unreachable', 'served'], expect: 'answer', elapsed: 9_000, expired: true },
    ];
    const failures: string[] = [];
    for (const row of rows) {
      try {
        const o = await runRow(ctx.universeRoot, row);
        const faults = o.kinds.slice(1).filter(k => k !== 'served').length;
        const ok = row.expect === 'answer'
          ? o.code === 0 && o.result?.ok === true && o.result?.provider === 'acp:hq agy:sim' && o.result?.answer === o.home && o.result?.toolRuns?.length === 1 && o.result.toolRuns[0].command === 'pwd' && o.result.toolRuns[0].out.trim() === o.home && o.sameTurn && faults === row.event.filter(k => k !== 'served').length && o.kinds.at(-1) === 'served' && JSON.stringify(o.kinds) === JSON.stringify(['tool', ...row.event]) && o.elapsed === row.elapsed && o.elapsed < o.policyMs
          : o.code === 1 && o.result?.ok === false && o.result?.error?.includes(`brain relay ${row.expect}`) && o.sameTurn && o.elapsed >= o.policyMs - 3000 && o.elapsed <= o.policyMs + 3000;
        if (!ok) failures.push(`${row.part}: expected ${row.expect === 'answer' ? 'same turn completes on the relay after every fault' : `failure ${row.expect} after ${o.policyMs}ms`}, observed ${JSON.stringify({ code: o.code, result: o.result, stderr: o.stderr, faults, elapsed: o.elapsed, first: o.kinds.slice(0, 7), sameTurn: o.sameTurn })}`);
      } catch (error) { failures.push(`${row.part}: expected ${row.expect}, observed ${String(error)}`); }
    }
    // The kernel retains the first LF-delimited diff; Unicode line separators preserve each
    // independent failure as a visible line through that boundary without dropping later rows.
    if (failures.length) return { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') };
    _resetRelayClientForTest();

    // C1: draining -> unreachable -> answer succeeds without paying; resident policy age is 12h (one hour meant a swap after each hourly install)
    const policy = residentPolicy();
    if (policy.age !== 43_200_000) {
      return { ok: false, reason: `Expected residentPolicy().age === 43200000, got ${policy.age}`, diff: String(policy.age) };
    }

    const waitBody = makeBody([refused('draining'), refused('draining'), gone, answer]);
    const waitOut = await waitBody.run();
    if (waitOut !== 'answer' || waitBody.paid.length !== 0 || waitBody.clock() >= SHIPPED_WAIT_MS) {
      return { ok: false, reason: 'C1 draining->gone->answer failed', diff: JSON.stringify({ waitOut, paid: waitBody.paid, clock: waitBody.clock() }) };
    }

    // #52449: a spare brain whose key has ended does not end the body while the relay is replaced
    const endedKeyWait = makeBody([gone, gone, answer], false, true);
    const endedKeyOut = await endedKeyWait.run();
    if (endedKeyOut !== 'answer' || endedKeyWait.clock() >= SHIPPED_WAIT_MS) {
      return { ok: false, reason: 'C1 ended-key wait failed', diff: JSON.stringify({ endedKeyOut, clock: endedKeyWait.clock() }) };
    }

    // E1: relay stays away -> fails with unreachable after wait; ended key names both reasons; disabled fails immediately; mayPay waits too, then pays; quota pays at once; 401 rekey missing token stops
    _resetRelayClientForTest();
    const away = makeBody([gone]);
    const awayErr = await away.run().then(() => '', e => String(e));
    if (!awayErr.includes('unreachable') || away.clock() < SHIPPED_WAIT_MS) {
      return { ok: false, reason: 'E1 away-relay did not wait and fail with unreachable', diff: JSON.stringify({ awayErr, clock: away.clock() }) };
    }

    // Next turn finds the relay back and does not stay skipped
    const backOut = await makeBody([answer]).run();
    if (backOut !== 'answer') {
      return { ok: false, reason: `E1 recovery after away failed: ${backOut}`, diff: JSON.stringify({ backOut }) };
    }

    const awayEndedKey = makeBody([gone], false, true);
    const awayEndedErr = await awayEndedKey.run().then(() => '', e => String(e));
    if (!/unreachable.*the fallback brain cannot start: openrouter_api_key lease ended/.test(awayEndedErr) || awayEndedKey.clock() < SHIPPED_WAIT_MS) {
      return { ok: false, reason: 'E1 away with ended key did not name both reasons', diff: JSON.stringify({ awayEndedErr, clock: awayEndedKey.clock() }) };
    }

    _resetRelayClientForTest();
    const disabled = makeBody([refused('disabled')]);
    const disabledErr = await disabled.run().then(() => '', e => String(e));
    if (!disabledErr.includes('disabled') || disabled.asked() !== 1 || disabled.clock() !== 0) {
      return { ok: false, reason: 'E1 non-restart refusal repeated or waited', diff: JSON.stringify({ disabledErr, asked: disabled.asked(), clock: disabled.clock() }) };
    }

    const paidBody = makeBody([gone], true);
    const paidOut = await paidBody.run();
    if (paidOut !== 'paid' || paidBody.clock() < SHIPPED_WAIT_MS) {
      return { ok: false, reason: 'E1 paid-allowed body did not wait for the relay before paying', diff: JSON.stringify({ paidOut, clock: paidBody.clock() }) };
    }
    _resetRelayClientForTest();
    const swapPaid = makeBody([refused('draining'), gone, answer], true);
    const swapPaidOut = await swapPaid.run();
    const quotaPaid = makeBody([refused('quota')], true);
    const quotaPaidOut = await quotaPaid.run();
    if (swapPaidOut !== 'answer' || swapPaid.paid.length || quotaPaidOut !== 'paid' || quotaPaid.clock() !== 0) {
      return { ok: false, reason: 'E1 a swap paid, or a used-up subscription no longer falls back at once', diff: JSON.stringify({ swapPaidOut, paid: swapPaid.paid, quotaPaidOut, clock: quotaPaid.clock() }) };
    }

    const tokens: (string | undefined)[] = ['old-key', undefined];
    let rekeyAsked = 0;
    const rekeyProvider = makeHqRelayProvider('agy', {
      url: () => 'http://100.64.0.9:7841',
      token: () => tokens.shift(),
      capsuleBase: () => 'c',
      log() {},
      sleep: async () => {},
      fallback: async () => null,
      fetch: (async () => {
        rekeyAsked++;
        return Response.json({ error: { code: 'unauthorized', status: 401, retryable: false } }, { status: 401 });
      }) as unknown as typeof fetch,
    });
    const rekeyErr = await (async () => {
      for await (const _ of rekeyProvider.streamChat!([{ role: 'user', content: 'x' }], {})) { /* drain */ }
      return '';
    })().catch(e => String(e));
    if (!rekeyErr.includes('not-configured') || rekeyAsked !== 1) {
      return { ok: false, reason: 'E1 401 rekey without token did not stop as not-configured', diff: JSON.stringify({ rekeyErr, rekeyAsked }) };
    }

    // U1: the CLI itself waits through a drain and disconnect, then the real relay path runs a local tool.
    const cli = await cliRestart(ctx.universeRoot);
    const tool = cli.result?.toolRuns?.[0];
    if (cli.code !== 0 || !cli.result?.ok || cli.result.provider !== 'acp:hq agy:sim' ||
        cli.seen.map(x => x.kind).join(',') !== 'draining,draining,unreachable,unreachable,served,served' ||
        cli.seen.some(x => x.backend !== 'agy') || cli.seen[4]!.at - cli.seen[0]!.at < 3000 ||
        cli.result.toolRuns?.length !== 1 || tool?.command !== 'pwd' || tool.exit !== 0 ||
        tool.out.trim() !== realpathSync(ctx.universeRoot) || cli.result.answer !== tool.out.trim()) {
      return { ok: false, reason: 'U1 CLI did not wait and resume on the real relay path', diff: JSON.stringify(cli) };
    }

    // U1 stream interruption: a partial response is cut, the shipped client re-requests the
    // same turn by message, then executes the host-local tool and completes that turn.
    const cut = await cliCutStream(ctx.universeRoot);
    const cutTool = cut.result?.toolRuns?.[0];
    const cutBodies = cut.seen.map(entry => entry.body.messages);
    const reRequested = cutBodies.length === 3 && JSON.stringify(cutBodies[0]) === JSON.stringify(cutBodies[1]);
    const toolMessage = cutBodies[2]?.at(-1);
    const toolResult = Array.isArray(toolMessage?.content)
      ? toolMessage.content.find((value: { type: string }) => value.type === 'tool_result')
      : undefined;
    const cutHome = realpathSync(ctx.universeRoot);
    const cutChecks = {
      code: cut.code === 0, ok: cut.result?.ok === true, cutSent: cut.cutSent,
      kinds: cut.seen.map(x => x.kind).join(',') === 'cut,tool,served', reRequested,
      toolMessage: toolResult?.content?.trim() === cutHome, provider: cut.result?.provider === 'acp:hq agy:sim',
      oneTool: cut.result?.toolRuns?.length === 1, command: cutTool?.command === 'pwd', exit: cutTool?.exit === 0,
      output: cutTool?.out.trim() === cutHome, answer: cut.result?.answer === cutTool?.out.trim(),
    };
    if (Object.values(cutChecks).some(value => !value)) {
      return { ok: false, reason: `U1 cut stream did not reconnect, re-request the same turn, and run the host tool: ${JSON.stringify({ cutChecks, kinds: cut.seen.map(x => x.kind), reRequested, toolResult })}`, diff: JSON.stringify(cut) };
    }

    ctx.recorder.event('relay-restart-wait', {
      policyAgeMs: policy.age,
      waitClockMs: waitBody.clock(),
      endedKeyWaitClockMs: endedKeyWait.clock(),
      awayClockMs: away.clock(),
      disabledAsked: disabled.asked(),
      paidClockMs: paidBody.clock(),
      rekeyAsked,
    });
    return { ok: true };
  },
}];
