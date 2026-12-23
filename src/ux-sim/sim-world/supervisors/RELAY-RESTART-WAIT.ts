import { createServer } from 'node:http';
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

// The peer is outside the product; the child is the shipped CLI, not a constructed provider.
async function cliRestart(universeRoot: string) {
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
      PATH: process.env.PATH, HOME: universeRoot, ELANOUS_STATE_DIR: universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${address.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-token',
      ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: '',
    };
    const child = spawnElanous(['brain', 'relay', 'try', 'agy', '--cwd', universeRoot, '--prompt', 'Run pwd and answer with its result.', '--json'], { stateDir: universeRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout!.setEncoding('utf8').on('data', s => { stdout += s; });
    child.stderr!.setEncoding('utf8').on('data', s => { stderr += s; });
    const timer = setTimeout(() => child.kill(), 30_000);
    const code = await new Promise<number | null>((ok, fail) => { child.once('error', fail); child.once('close', ok); }).finally(() => clearTimeout(timer));
    let result: { ok?: boolean; provider?: string; answer?: string; toolRuns?: { command: string; out: string; exit: number }[] } | undefined;
    try { result = JSON.parse(stdout.trim().split('\n').at(-1)!); } catch { /* report raw output */ }
    return { code, stdout, stderr, result, seen };
  } finally {
    await new Promise<void>(ok => server.close(() => ok()));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-RESTART-WAIT',
  title: 'A body with no other brain waits out relay drain/unreachable and continues on the new relay',
  async run(ctx) {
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
        tool.out.trim() !== ctx.universeRoot || cli.result.answer !== tool.out.trim()) {
      return { ok: false, reason: 'U1 CLI did not wait and resume on the real relay path', diff: JSON.stringify(cli) };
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
