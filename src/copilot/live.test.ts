// COPILOT-GOAL-CONDUCTOR slice 2 — the live door's contract: the real liveCopilotPorts over a stand-in `eln` executable (agent --json ·
// mission run/status with a worker-event ledger · usage --json), so the exact argv, cwd, ledger paths and JSON shapes the live
// ports rely on are exercised without a model. The brain is the only override (opts.llm).
import { describe, expect, test } from 'bun:test';
import { chatScene } from '../../apps/pwa/src/components/goal/ask-here-scene.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copilotEventLine } from '../cli/copilot-cli.js';
import type { CopilotEvent } from './events.js';
import { verifyElanousLiveProgress } from '../ux-sim/sim-world/copilot/copilot-elanous-live-progress.js';
import { answerHere, askHere } from './ask-here.js';
import { handleCopilot } from '../nexus/api/copilot-route.js';
import { loadCopilotPolicy } from './goal.js';
import { runCopilotGoal } from './graph.js';
import { bodySignedOut } from '../graph-runner/body-handler.js';
import { agyRowEvents, liveCopilotPorts, presentBodies, signedOutBodies, supplyFromUsage } from './live.js';

const loaded = loadCopilotPolicy();
// The outcomes of these runs are not outcomes of this computer.
const policy = { ...loaded, assign: { ...loaded.assign, outcomesLedger: join(realpathSync(mkdtempSync(join(tmpdir(), 'copilot-outcomes-'))), 'outcomes.jsonl') } };

const FAKE_ELN = `#!/bin/sh
# stand-in eln: records argv, answers the four doors the live ports use
echo "$PWD :: $1 $2 $(printf '%s' "$3" | head -n1 | cut -d' ' -f1)" >> "$FAKE_STATE/argv.log"
case "$1 $2" in
  "agent --json")
    printf 'hello from elanous\\n' > hello.txt
    echo '{"sessionId":"sess-1","provider":"fake","model":"fake","reply":"wrote hello.txt"}' ;;
  "mission run")
    mkdir -p "$FAKE_STATE/agent-missions"
    printf 'hello from %s\\n' "$4" > hello.txt
    echo '{"ts":"2026-12-04T00:00:00Z","missionId":"m-1","event":{"kind":"tool","name":"apply_patch","phase":"start"}}' >> "$FAKE_STATE/agent-missions/m-1.worker-events.jsonl"
    echo '{"missionId":"m-1","event":{"kind":"output","stream":"stdout","text":"Writing hello.txt"}}' >> "$FAKE_STATE/agent-missions/m-1.worker-events.jsonl"
    echo '{"ts":"2026-12-04T00:00:01Z","missionId":"m-1","event":{"kind":"tool","name":"apply_patch","phase":"end"}}' >> "$FAKE_STATE/agent-missions/m-1.worker-events.jsonl"
    echo '{"id":"m-1","missionId":"m-1","status":"running","artifacts":[]}' ;;
  "mission status")
    echo '{"id":"m-1","missionId":"m-1","status":"done","workerState":{"state":"done"},"body":"wrote hello.txt","result":"wrote hello.txt"}' ;;
  "usage --json")
    echo '{"rows":[{"provider":"codex","subscription":{"status":"available","remainingPercent":72}},{"provider":"claude","subscription":{"status":"unavailable","reason":"query-does-not-supply"}}]}' ;;
  "decisions raise")
    if [ -f "$FAKE_STATE/ledger-broken" ]; then echo 'error: database is locked' >&2; exit 1; fi
    echo 'Ledger writes require headquarters; send the request to headquarters. (본부는 unknown gen unknown — 원장 쓰기는 지금 본부로 보내라)' >&2; exit 1 ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`;

const brain = async (system: string): Promise<string> => {
  if (system.startsWith('You turn a goal')) return JSON.stringify({ deliverable: 'hello.txt', doneWhen: [{ id: 'c1', kind: 'file', path: 'hello.txt', contains: 'hello' }], questions: [] });
  return JSON.stringify({ parts: [{ id: 'p1', title: 'hello', kind: 'code', brief: 'Write hello.txt saying hello.', dependsOn: [], checks: ['c1'] }] });
};

describe('copilot live door', () => {
  test('supply from eln usage rows · agy hand rows · event lines', () => {
    expect(supplyFromUsage({ rows: [
      { provider: 'codex', subscription: { status: 'available', remainingPercent: 40 } },
      { provider: 'codex', subscription: { status: 'available', remainingPercent: 70 } },
      { provider: 'agy', subscription: { status: 'unavailable', reason: 'query-does-not-supply' } },
    ] }, policy)).toEqual({ elanous: null, codex: 70, claude: null, agy: null });
    expect(agyRowEvents({ kind: 'tool.started', payload: { title: 'fs/write_text_file' } })).toEqual([{ kind: 'tool', name: 'fs/write_text_file', phase: 'start' }]);
    expect(agyRowEvents({ kind: 'turn.terminal', payload: {} })).toEqual([]);
    const e = { v: 1, seq: 3, at: '2026-12-04T00:00:00Z', run: 'r', type: 'verify', round: 1, pass: false, results: [{ check: 'c1', ok: false, detail: 'hello.txt missing' }] } as CopilotEvent;
    expect(copilotEventLine(e)).toBe('✘ verify round 1: c1✗ hello.txt missing');
  });

  // installed bodies = policy bin on PATH; the fake PATH holds only the bins a case names
  const fakePath = (root: string, bins: readonly string[]): string => {
    const dir = join(root, 'bin'); mkdirSync(dir, { recursive: true });
    for (const b of bins) { writeFileSync(join(dir, b), '#!/bin/sh\nexit 0\n'); chmodSync(join(dir, b), 0o755); }
    return dir;
  };

  test('installed bodies come from PATH · a body whose bin is missing is not present', () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-present-'));
    try {
      expect(presentBodies(policy, fakePath(root, ['codex', 'claude', 'agy']))).toEqual(['codex', 'claude', 'agy']);
      expect(presentBodies(policy, '')).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('an AI program nobody is signed in to gets no work; «not known» and a failed question keep it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-signed-'));
    try {
      const answers = { codex: false, claude: null } as const; // null = the program did not say
      const asked: string[] = [];
      const signedOut = (ids: Parameters<typeof signedOutBodies>[0]) => signedOutBodies(ids, async (id) => { asked.push(id); return answers[id]; });
      const ports = liveCopilotPorts({ policy, stateRoot: root, pathEnv: fakePath(root, ['codex', 'claude', 'agy']), signedOut });
      expect(await ports.present!()).toEqual(['claude', 'agy', 'elanous']);
      expect(asked.sort()).toEqual(['claude', 'codex']); // agy has no such answer
      expect(await signedOutBodies(['codex'], async () => { throw new Error('no answer'); })).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('Windows: a command is a file with an extension (eln.cmd · codex.exe) — the bare name never exists there', () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-present-win-'));
    try {
      const dir = fakePath(root, ['eln.cmd', 'codex.exe', 'claude']);
      expect(presentBodies(policy, dir, true)).toEqual(expect.arrayContaining(['elanous', 'codex']));
      expect(presentBodies(policy, dir, true)).not.toContain('claude');
      expect(presentBodies(policy, dir, false)).toEqual(['claude']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('its own Elanous body is present even when PATH has no eln (the app right after a first install)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-present-self-'));
    try { expect(await liveCopilotPorts({ policy, stateRoot: root, pathEnv: '' }).present!()).toEqual(['elanous']); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('the needs-you card is one `eln decisions raise` accepts, and its answer comes back', async () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-card-'));
    const decisions = join(root, 'decisions'); const entry = join(root, 'eln.ts');
    // the real command over a temporary ledger: a stand-in would accept any option key (the card was never raised: `answer=` is not a key)
    writeFileSync(entry, `import { Command } from ${JSON.stringify(Bun.resolveSync('commander', import.meta.dir))};
import { registerDecisionsCommands } from ${JSON.stringify(join(import.meta.dir, '../cli/decisions-cli.ts'))};
const p = new Command(); registerDecisionsCommands(p, { stateDir: ${JSON.stringify(decisions)} });
await p.parseAsync(process.argv);
`);
    try {
      const raised: (string | null)[] = []; const stop = new AbortController();
      const ports = liveCopilotPorts({ policy, stateRoot: root, eln: [process.execPath, entry], signal: stop.signal, sleep: async () => stop.abort() });
      const answer = await ports.askHuman({ title: '빵집 홈페이지', why: 'the folder does not say it', questions: ['상호는?'] } as never, (id) => { raised.push(id); });
      expect(raised.length).toBe(1);
      expect(answer.answered).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);

  for (const mode of ['elanous', 'mixed', 'auto-no-elanous'] as const) {
    test(`${mode}: a plain folder goal reaches done through the live ports`, async () => {
      // realpath: macOS tmpdir is /var → /private/var, and the stand-in eln logs $PWD (the resolved path)
      const root = realpathSync(mkdtempSync(join(tmpdir(), `copilot-live-${mode}-`)));
      try {
        const state = join(root, 'state');
        const work = join(root, 'work');
        mkdirSync(state, { recursive: true }); mkdirSync(work, { recursive: true });
        const fake = join(root, 'eln');
        // the state path is baked into the script (a gate runner may not pass this process's env to children)
        writeFileSync(fake, FAKE_ELN.replaceAll('$FAKE_STATE', state)); chmodSync(fake, 0o755);
        // auto-no-elanous: the default mode on a machine with codex · claude · agy and no Elanous — Elanous is never assigned
        const pathEnv = fakePath(root, mode === 'auto-no-elanous' ? ['codex', 'claude', 'agy'] : ['eln', 'codex', 'claude', 'agy']);
        const ports = liveCopilotPorts({ policy, stateRoot: state, eln: [fake], llm: brain, pollMs: 1, sleep: async () => undefined, pathEnv, signedOut: async () => [] });
        const events: CopilotEvent[] = [];
        const out = await runCopilotGoal({ goal: 'Say hello in a file.', workdir: work, mode: mode === 'auto-no-elanous' ? 'auto' : mode }, ports, { stateRoot: state, runId: `live-${mode}`, onEvent: (x) => events.push(x) });
        expect([out.terminal, out.artifacts]).toEqual(['done', ['hello.txt']]);
        expect(existsSync(join(work, '.git'))).toBe(false);
        const argv = readFileSync(join(state, 'argv.log'), 'utf8').trim().split('\n').map((l) => (l.split(' :: ')[1] ?? '').trim());
        if (mode === 'elanous') expect(argv).toEqual(['usage --json', 'agent --json --stream-events']);
        else {
          if (mode === 'auto-no-elanous') expect(events.find((x) => x.type === 'goal')).toMatchObject({ mode: 'auto', bodies: ['codex', 'claude', 'agy'] });
          expect(argv).toEqual(['usage --json', 'mission run --agent', 'mission status m-1']);
          expect(events.filter((x) => x.type === 'pane-message' && x.direction === 'from').map((x) => x.type === 'pane-message' ? x.kind : '')).toEqual(['tool', 'progress', 'tool', 'reply']);
          expect(out.receipts[0]?.body).toBe('codex');
          // the real door says status «done» (workerState done) — the receipt must read it as ok, not error
          expect(out.receipts[0]?.ended).toBe('ok');
          expect(readFileSync(join(work, '.elanous-copilot', 'p1-codex-1.prompt.md'), 'utf8')).toContain('Done when (checked on the files, not on your reply): hello.txt contains «hello»');
        }
        expect(readFileSync(join(state, 'argv.log'), 'utf8').split('\n').filter((l) => /agent --json|mission run/.test(l)).every((l) => l.startsWith(`${work} :: `))).toBe(true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, 60_000);
  }
  test('no decision ledger on this computer: a question about the work is asked in the chat, and the answer goes on; stuck matters stay a failure', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'copilot-ask-here-')));
    try {
      const state = join(root, 'state'), work = join(root, 'work'), fake = join(root, 'eln');
      mkdirSync(state, { recursive: true }); mkdirSync(work, { recursive: true });
      writeFileSync(fake, FAKE_ELN.replaceAll('$FAKE_STATE', state)); chmodSync(fake, 0o755);
      const told: string[] = [];
      const asking = async (system: string, user: string): Promise<string> => {
        const text = await brain(system);
        if (!system.startsWith('You turn a goal')) return text;
        told.push(user);
        return told.length > 1 ? text : JSON.stringify({ ...JSON.parse(text) as object, questions: ['When does the shop open?'] });
      };
      const run = 'copilot-ask-1';
      const ports = liveCopilotPorts({ policy, stateRoot: state, eln: [fake], llm: asking, pollMs: 1, sleep: async () => undefined, pathEnv: fakePath(root, ['eln']), askHere: askHere(run) });
      const door = (path: string, body: unknown, token = 't') => handleCopilot(new Request(`http://d/v1/copilot/runs/${path}/answer`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }),
        { authorize: (req) => req.headers.get('authorization') === 'Bearer t', stateRoot: state, modes: () => [], start: async () => undefined });
      const card = `ask:${run}:1`;
      const replies: number[] = [];
      const out = await runCopilotGoal({ goal: 'Say hello in a file.', workdir: work, mode: 'elanous' }, ports, { stateRoot: state, runId: run, onEvent: (e) => {
        if (e.type !== 'needs-you') return;
        expect([e.card, e.questions]).toEqual([card, ['When does the shop open?']]);
        void (async () => {
          for (const [path, body, token] of [[run, { card, note: 'x' }, 'other'], [run, { card, note: ' ' }], ['copilot-other', { card, note: 'x' }], [run, { card: `ask:${run}:9`, note: 'x' }], [run, { card, note: '오전 8시' }], [run, { card, note: 'again' }]] as Array<[string, unknown, string?]>) replies.push((await door(path, body, token)).status);
        })();
      } });
      expect(out.terminal).toBe('done');
      expect(replies).toEqual([401, 400, 400, 409, 200, 409]);
      expect(told[1]).toContain('오전 8시');
      // no body left, red checks: the chat has no answer for that
      await expect(ports.askHuman({ title: 't', questions: ['No body can take p1 now. Which body should?'], why: 'x' }, () => undefined)).rejects.toThrow('not raised');
      const later = ports.askHuman({ title: 't', questions: ['q'], why: 'x', aboutTheWork: true }, (id) => { answerHere(id!, null); });
      expect(await later).toEqual({ answered: false, card: `ask:${run}:2`, answers: {} });
      // headquarters whose ledger failed for another reason: the failure is said, the question does not move to the chat
      writeFileSync(join(state, 'ledger-broken'), '');
      await expect(ports.askHuman({ title: 't', questions: ['q'], why: 'x', aboutTheWork: true }, () => undefined)).rejects.toThrow('database is locked');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
  test('Windows chat follows its own local question through an answer and resumed work', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'copilot-chat-scene-')));
    let scene: Awaited<ReturnType<typeof chatScene>> | undefined;
    try {
      const state = join(root, 'state'), work = join(root, 'work'), fake = join(root, 'eln');
      mkdirSync(state); mkdirSync(work);
      writeFileSync(fake, FAKE_ELN.replaceAll('$FAKE_STATE', state)); chmodSync(fake, 0o755);
      const told: string[] = [];
      const asking = async (system: string, user: string) => {
        const result = await brain(system);
        if (!system.startsWith('You turn a goal')) return result;
        told.push(user);
        return told.length === 1 ? JSON.stringify({ ...JSON.parse(result), questions: ['When does the shop open?'] }) : result;
      };
      let finished!: Promise<Awaited<ReturnType<typeof runCopilotGoal>>>;
      let notify!: () => void;
      const question = new Promise<void>((resolve) => { notify = resolve; });
      const run = 'copilot-chat-scene';
      const deps = {
        authorize: (req: Request) => req.headers.get('authorization') === 'Bearer normal-account',
        stateRoot: state, modes: () => ['elanous'], newRunId: () => run,
        start: (input: { runId: string; goal: string; workdir: string; mode: string }, signal: AbortSignal) => {
          const ports = liveCopilotPorts({ policy, stateRoot: state, signal, eln: [fake], llm: asking, pollMs: 1, sleep: async () => undefined, pathEnv: fakePath(root, ['eln']), askHere: askHere(input.runId) });
          finished = runCopilotGoal(input, ports, { stateRoot: state, runId: input.runId, signal, onEvent: (e) => { if (e.type === 'needs-you' && e.card) notify(); } });
          return finished;
        },
      };
      const route = (path: string, init: RequestInit = {}) => handleCopilot(new Request(`http://local${path}`, { ...init, headers: { ...init.headers, authorization: 'Bearer normal-account' } }), deps);
      const client = {
        fetchJson: async (path: string, init?: RequestInit) => { const res = await route(path, init); const body = await res.json(); if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(body)}`); return body; },
        fetchResponse: (path: string) => route(path),
      };
      const started = await client.fetchJson('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: 'Say hello in a file.', dir: work, mode: 'elanous' }) }) as { run: string };
      expect(started.run).toBe(run);
      await question;
      scene = await chatScene(client as never, { run: started.run, goal: 'Say hello in a file.', projectId: 'normal-account-project', doneWhen: [], deliverable: '' });
      expect(scene.text()).toContain('When does the shop open?');
      const rejected = await route('/v1/copilot/runs/copilot-another/answer', { method: 'POST', body: JSON.stringify({ card: `ask:${run}:1`, note: 'wrong run' }) });
      expect(rejected.status).toBe(400);
      expect(told.length).toBe(1);
      await scene.answer('오전 8시');
      const out = await finished;
      expect(told[1]).toContain('오전 8시');
      expect(out.terminal).toBe('done');
      expect(readFileSync(join(work, 'hello.txt'), 'utf8')).toContain('hello');
      await scene.refresh();
      expect(scene.text()).toContain('It is made.');
      expect(readFileSync(join(state, 'argv.log'), 'utf8')).toContain('decisions raise');
    } finally { await scene?.close(); rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
  test('ELAN-ASK-RUN-824A716D-9AEE-4966-BE5A-EA751B5F8C12: a failed scene read never becomes a made result', async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const client = {
      fetchJson: async () => { throw new Error('network timeout'); },
      fetchResponse: () => new Response(null, { status: 503 }),
    };
    let scene: Awaited<ReturnType<typeof chatScene>> | undefined;
    try {
      scene = await chatScene(client as never, {
        run: 'ELAN-ASK-RUN-824A716D-9AEE-4966-BE5A-EA751B5F8C12', goal: 'Check the failed scene read',
        projectId: 'normal-account-windows-chat', doneWhen: [], deliverable: '',
      });
      expect(scene.text()).toContain('Check the failed scene read');
      await scene.refresh();
      expect(scene.text()).not.toContain('It is made.');
    } finally {
      await scene?.close();
    }
    expect(Object.getOwnPropertyDescriptor(globalThis, 'navigator')).toEqual(before);
  });
  test('reopening a failed chat scene restores the original navigator each time', async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const client = {
      fetchJson: async () => { throw new Error('network timeout'); },
      fetchResponse: () => new Response(null, { status: 503 }),
    };
    for (const run of ['first-run', 'second-run']) {
      const scene = await chatScene(client as never, { run, goal: 'Check repeated scene', projectId: 'project', doneWhen: [], deliverable: '' });
      try {
        expect(scene.text()).toContain('Check repeated scene');
        expect(scene.text()).not.toContain('It is made.');
      } finally { await scene.close(); }
      expect(Object.getOwnPropertyDescriptor(globalThis, 'navigator')).toEqual(before);
    }
  });
  test('a scene that fails to mount restores the original navigator', async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const client = { fetchJson: async () => ({}), fetchResponse: () => new Response() };
    const started = { get run(): string { throw new Error('broken run'); }, goal: 'Broken', projectId: 'project', doneWhen: [], deliverable: '' };
    try {
      await expect(chatScene(client as never, started)).rejects.toThrow('broken run');
      expect(Object.getOwnPropertyDescriptor(globalThis, 'navigator')).toEqual(before);
    } finally {
      if (before) Object.defineProperty(globalThis, 'navigator', before);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });
  test('Elanous persists tool and progress events while the agent is still running', async () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-elanous-events-'));
    try { await verifyElanousLiveProgress(root); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });

  // HETERO-BODY-SIGNIN-FALLBACK (12-06 msb1 live): the mission starts, the body CLI dies at its own sign-in before any tool turn —
  // the part keeps turns 0 so handler:body reads it as the body's sign-in (next body), never as the work failing the node
  for (const [agent, error] of [
    ['claude', 'Error: agent exited with code 1: Your Claude session has expired. Sign in again to continue (claude auth login).'],
    ['agy', 'Error: agent exited with code 1: agy acp auth: Authentication required'],
  ] as const) {
    test(`${agent}: a mission that fails at its sign-in keeps 0 turns → the body door reads it as signed out`, async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), `copilot-signin-${agent}-`)));
      try {
        const state = join(root, 'state'); const work = join(root, 'work');
        mkdirSync(state, { recursive: true }); mkdirSync(work, { recursive: true });
        const fake = join(root, 'eln');
        writeFileSync(fake, `#!/bin/sh
case "$1 $2" in
  "mission run") echo '{"id":"m-2","missionId":"m-2","status":"running","artifacts":[]}' ;;
  "mission status") echo '{"id":"m-2","missionId":"m-2","status":"failed","workerState":{"state":"failed"},"error":${JSON.stringify(error).replaceAll("'", "'\\''")}}' ;;
  *) exit 9 ;;
esac
`); chmodSync(fake, 0o755);
        const ports = liveCopilotPorts({ policy, stateRoot: state, eln: [fake], llm: brain, pollMs: 1, sleep: async () => undefined, pathEnv: '' });
        const r = await ports.runPart({ part: { id: 'make', title: 'make', kind: 'doc', goal: 'g' } as never, body: agent, via: 'structured', workdir: work,
          brief: 'b', env: {}, attempt: 1, session: null, timeoutMs: 60_000 }, () => {});
        expect([r.ended, r.turns, r.text]).toEqual(['error', 0, error]);
        expect(bodySignedOut({ ended: r.ended, text: r.text, workTurns: r.turns })).toBe(true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
});
