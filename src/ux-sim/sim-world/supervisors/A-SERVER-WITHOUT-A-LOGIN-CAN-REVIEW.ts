// 12-31: 25 results of reviews on rented servers ended with «No LLM provider available». The brain was there, over the relay of headquarters;
// only the question «how hard does the reviewer think here» looked for a sign-in of the server itself and ended the review before its first word.
// Real: the reviewer that `eln self review` builds, the relay client, its wire. Synthetic: the relay's answers, an empty home folder.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { makeReviewApiLlm, reviewEffortHere } from './src/agent-substrate/review-api-llm.ts';
import { relayFailureCode } from './src/agent-substrate/review-brain-placement.ts';
import { resolveRoleLlm } from './src/user-config.ts';
import { registerGreenCommands } from './src/cli/green-cli.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
const failures = [], root = process.argv[1];
setElanousConfigDir(root, 'programmatic');
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const asked = []; let answer = 'ok';
const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
  asked.push(await req.json());
  if (answer !== 'ok') return Response.json({ error: { code: answer, retryable: false } }, { status: 429 });
  return new Response(JSON.stringify({ admitted: { backend: asked.at(-1).backend, ref: 'session-1' } }) + '\n' + JSON.stringify({ event: { type: 'text', delta: 'VERDICT: clear' } }) + '\n' + JSON.stringify({ done: true }) + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
} });
process.env.ELANOUS_BRAIN_RELAY_URL = 'http://127.0.0.1:' + relay.port; process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'synthetic'; process.env.ELANOUS_BRAIN_RELAY_CAPSULE = 'review-1';
const run = async model => { try { return await makeReviewApiLlm(model, { pinProvider: true })('Read this change'); } catch (e) { return 'ERR ' + (e?.message ?? e); } };
let own = ''; try { own = resolveRoleLlm('review').provider; } catch (e) { own = 'none: ' + e.name; }
want('this server has no sign-in of its own', own === 'none: NoLlmProviderAvailableError', own);
for (const backend of ['codex', 'claude', 'agy']) want('a review over the relay is answered (' + backend + ')', await run('hq:' + backend) === 'VERDICT: clear', await run('hq:' + backend));
want('it thinks as hard as the review role says', asked.every(a => a.options.reasoningEffort === 'high'), asked.map(a => a.options.reasoningEffort));
process.env.ELANOUS_ROLE_LLM_REVIEW = JSON.stringify({ tier: 'better' }); await run('hq:codex'); delete process.env.ELANOUS_ROLE_LLM_REVIEW;
want('another value of the role is followed', asked.at(-1).options.reasoningEffort === 'medium', asked.at(-1).options.reasoningEffort);
let other = ''; try { reviewEffortHere(() => { throw new Error('the settings cannot be read'); }); } catch (e) { other = e.message; }
want('any other error ends the review with its own words', other === 'the settings cannot be read', other);
answer = 'payer-at-cap'; const refused = await run('hq:codex');
want('a refusal of the relay keeps its own name, so the review is tried again', relayFailureCode(refused) === 'payer-at-cap', refused);
const plain = await run('a-model-without-a-relay');
want('a review without the relay still says that no sign-in is there', plain.startsWith('ERR '), plain);
relay.stop(true);
// The check that runs by itself: «eln green status» counts the saved results that name a rented server.
const now = Date.now(), put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }, results = [];
const review = (pr, host, more = {}, minutes = 5) => { const head = String(pr).repeat(40).slice(0, 40); results.push(JSON.stringify({ phase: 'result', at: new Date(now - minutes * 60000).toISOString(), meta: { pr, head, reviewed: true } }));
  put(join(root, 'review-results/pr-' + pr + '-' + head.slice(0, 12) + '.json'), JSON.stringify({ pr: String(pr), reviewed: true, verdict: 'warn', ...(host ? { reviewHost: host } : {}), ...more })); };
review(11, 'worker-7'); review(11, 'worker-7'); review(12, 'minih'); review(13, null); review(14, 'worker-7', {}, 90); review(15, 'worker-7', { reviewed: false, verdict: null });
put(join(root, 'stage-ledger/review.jsonl'), results.join('\n') + '\n');
const status = async (...args) => { const lines = [], log = console.log; console.log = l => lines.push(l); try { const green = new Command(); registerGreenCommands(green, { now: () => now, stampRoot: root, history: () => [], rented: h => h === 'worker-7' }); await green.parseAsync(['green', 'status', ...args], { from: 'user' }); } finally { console.log = log; } return lines.join('\n'); };
const seen = JSON.parse(await status('--json')).reviews;
want('only a finished review of the last hour counts, once for each head', JSON.stringify(seen) === JSON.stringify({ finished: 3, rented: 1, unnamed: 1, last: { pr: 11, host: 'worker-7', verdict: 'warn' } }), seen);
want('the line names the last one', (await status()).includes('지난 한 시간 1 (모두 3, 서버 이름이 없는 것 1) · 마지막 #11 warn worker-7'), (await status()).split('\n').at(-1));
console.log(failures.join('\u2028'));
process.exit(0);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SERVER-WITHOUT-A-LOGIN-CAN-REVIEW',
  title: 'A server without a sign-in reviews over the relay of headquarters, and a refusal of the relay keeps its own name',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'); mkdirSync(home, { recursive: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|_TOKEN$|LLM|CODEX|CLAUDE|GROK|RELAY/u.test(k)));
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000, env: { ...env, HOME: home, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } as unknown as NodeJS.ProcessEnv });
    const said = (r.stdout ?? '').trim();
    ctx.recorder.event('review.server-without-login', { status: r.status, said });
    if (r.status !== 0) return { ok: false, reason: 'the run stopped', diff: `${r.stderr ?? ''}`.slice(-1500) };
    return said ? { ok: false, reason: said.split('\u2028')[0]!, diff: said } : { ok: true };
  },
}];
