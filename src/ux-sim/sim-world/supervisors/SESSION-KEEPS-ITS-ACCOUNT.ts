// SESSION-KEEPS-ITS-ACCOUNT (12-24) — three missions of one afternoon ended with `continue-other-account`: the next turn named the account of its
// session, the shared door dropped the name, and two accounts of nearly equal pace had changed places. The accounts are declared the way the
// headquarters' own file declares them (credits until the reset, denied by an override). Real runner and store; the codex CLI is a stand-in.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { createMissionOutStore, createProcessAgentRunner } from '../../../agent-mission/mission-out.js';
import type { LlmAccountDecision } from '../../../kit/resource-facts/llm-decide.js';
import type { SimWorldScenario } from '../types.js';

const GOAL = 'WRITE THE FEATURE', RED = 'a.test.ts is red';

/** One mission of two turns. `second` = what the policy says when the next turn starts. */
async function twoTurns(root: string, second: { order: string[]; closed?: string[]; signedOut?: string[] }) {
  mkdirSync(join(root, 'work'), { recursive: true });
  for (const a of ['team', 'third', 'default']) {
    mkdirSync(join(root, a));
    writeFileSync(join(root, a, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
  }
  writeFileSync(join(root, 'codex'), `#!/bin/sh
[ "$1" = exec ] || exit 0
A=$(basename "$CODEX_HOME"); case "$*" in *resume*) HOW=resumed;; *) HOW=new;; esac
cat > "${root}/prompt"; echo "$A $HOW" >> "${root}/ran"
mkdir -p "$CODEX_HOME/sessions/2026"; echo '{"type":"turn_context","payload":{"model":"sim-model"}}' >> "$CODEX_HOME/sessions/2026/rollout-session-$A.jsonl"
echo "{\\"type\\":\\"thread.started\\",\\"thread_id\\":\\"session-$A\\"}"
echo '{"type":"turn.completed"}'
`, { mode: 0o700 });
  let now: typeof second = { order: ['third', 'team', 'default'] };
  const ports: LiveCodexHomePorts = {
    accounts: () => ['team', 'third', 'default'].map(account => ({ account, homes: [join(root, account)], credits: true, untilReset: account !== 'default' })),
    decision: () => ({ revision: 'scene', stateAt: 'now', stateStale: false, route: { 'openai-codex': now.order }, accounts: ['team', 'third', 'default'].map((account) => {
      const shut = now.closed?.includes(account) ?? false;
      return { id: `openai-codex:${account}`, provider: 'openai-codex', account, level: shut ? 'L3' : 'L0', routable: !shut,
        credits: { value: false, winner: { layer: 'OP', why: 'no paid credits' } }, skip: { value: shut, winner: shut ? { layer: 'level', why: 'the week is used up' } : null } };
    }) }) as unknown as LlmAccountDecision,
    refusal: { hqUnread: () => false, mayBill: () => true, elsewhere: () => null },
    pace: () => Object.fromEntries(now.order.map((a, i) => [`openai-codex:${a}`, { pace: 3 + i / 100 }])),
    hasLogin: home => !now.signedOut?.some(a => home === join(root, a)), home: () => root, owner: () => true, fleet: () => false,
  };
  const store = createMissionOutStore(root), out = join(root, 'out.md');
  const record = store.create({ agent: 'codex', model: 'sim-model', prompt: GOAL, cwd: join(root, 'work'), outputPath: out, targetOutputPath: out });
  const run = createProcessAgentRunner(root, undefined, { HOME: root, PATH: `${root}:${process.env.PATH}` }, ports);
  await run(record, GOAL, undefined);
  const session = store.read(record.missionId)!.session!;
  now = second;
  let error = '';
  try { const r = await run({ ...record, continues: { missionId: record.missionId, session } }, RED, undefined); if (r.code !== 0) error = r.stderr ?? 'failed'; }
  catch (e) { error = String((e as Error).message); }
  const read = (f: string) => readFileSync(join(root, f), 'utf8').trim();
  return { ran: read('ran').split('\n'), goalTold: read('prompt').includes(GOAL), redTold: read('prompt').includes(RED), error: error.split(':')[0]!, now: store.read(record.missionId)!.session?.account };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SESSION-KEEPS-ITS-ACCOUNT', title: 'The next turn of a codex session runs on the account it began with, and moves only when that account is closed',
  async run({ universeRoot, recorder }) {
    const turn = (name: string, second: Parameters<typeof twoTurns>[1]) => twoTurns(join(universeRoot, name), second);
    const seen = {
      swapped: await turn('swapped', { order: ['team', 'third', 'default'] }),
      closed: await turn('closed', { order: ['team', 'default'], closed: ['third'] }),
      allClosed: await turn('all-closed', { order: ['default'], closed: ['third', 'team'] }),
      signedOut: await turn('signed-out', { order: ['team', 'third', 'default'], signedOut: ['third'] }),
    };
    recorder.event('session.account', seen);
    const want: typeof seen = {
      swapped: { ran: ['third new', 'third resumed'], goalTold: false, redTold: true, error: '', now: 'third' },
      closed: { ran: ['third new', 'team new'], goalTold: true, redTold: true, error: '', now: 'team' },
      // `default` is always the owner's own paid login: no door hands work to it
      allClosed: { ran: ['third new'], goalTold: true, redTold: false, error: 'account-closed', now: 'third' },
      signedOut: { ran: ['third new'], goalTold: true, redTold: false, error: 'continue-other-account', now: 'third' },
    };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the next turn left the account of its session', diff: JSON.stringify({ seen, want }) };
  },
}];
