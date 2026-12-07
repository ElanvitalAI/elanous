// COPILOT-GOAL-CONDUCTOR slice 2 — the live door's contract: the real liveCopilotPorts over a stand-in `eln` executable (agent --json ·
// mission run/status with a worker-event ledger · usage --json), so the exact argv, cwd, ledger paths and JSON shapes the live
// ports rely on are exercised without a model. The brain is the only override (opts.llm).
import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copilotEventLine } from '../cli/copilot-cli.js';
import type { CopilotEvent } from './events.js';
import { verifyElanousLiveProgress } from '../ux-sim/sim-world/copilot/copilot-elanous-live-progress.js';
import { loadCopilotPolicy } from './goal.js';
import { runCopilotGoal } from './graph.js';
import { bodySignedOut } from '../graph-runner/body-handler.js';
import { agyRowEvents, liveCopilotPorts, presentBodies, supplyFromUsage } from './live.js';

const policy = loadCopilotPolicy();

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
        const ports = liveCopilotPorts({ policy, stateRoot: state, eln: [fake], llm: brain, pollMs: 1, sleep: async () => undefined, pathEnv });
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
