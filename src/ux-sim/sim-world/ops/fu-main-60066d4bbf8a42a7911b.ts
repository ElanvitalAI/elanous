// FU-MAIN-60066D4BBF8A42A7911B — RECOVERY test failure A71AE16BF9C745BCF4D2-107: ops-ledger turn scenario OP ack is info mail
// Reproduce-first evidence. The failure id is sha256(['test', testId, testId]) (failure-inbox recordFailure); a scan of
// main resolved it to the ops-ledger one-turn scenario test, which failed on main because its OP → TC acknowledgement
// carried no intent and the post gate (no-act-door) refuses an OP request to TC outside TC's act doors. The fix sends the
// acknowledgement as info mail. This scene drives the REAL MsgPost tool path in ctx.universeRoot: the old call is refused
// with the gate's literal reason, the fixed call is stored, and the test file carries the fixed call. Literals only.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_FILE = 'src/skills/tools/ops-ledger.test.ts';
const TEST_ID = TEST_FILE + ' > ops-ledger 한 턴 시나리오 — OP 가 우편 5통을 읽고 판을 손본다 > '
  + 'RunShell 시도는 네이티브로 안내되고 · 셸 subprocess 0 · 네이티브 호출마다 <300ms · 호출 관측 줄';
const TICKET_HASH = 'A71AE16BF9C745BCF4D2'; // the RECOVERY failure id of this cell
const REFUSAL = 'no-act-door: TC acts only through doors';
const FIXED_CALL = "['MsgPost', { from: 'OP', to: 'TC', body: '5통 확인', intent: 'info' }]";
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-60066D4BBF8A42A7911B',
    title: "RECOVERY test failure A71AE16BF9C745BCF4D2-107: ops-ledger turn scenario OP ack is info mail",
    async run(ctx) {
      const root = ctx.universeRoot;
      const { recordFailure, failures } = await import('../../../kit/failure-inbox/index.js');
      // 1) Identity: the real failure inbox mints this cell's failure id from exactly this test identity.
      const first = recordFailure(TEST_ID, { kind: 'test', ref: TEST_ID, by: 'RECOVERY' }, join(root, 'inbox'), 1_800_000_000_000);
      ctx.recorder.event('identity', { first });
      if (!first.startsWith(TICKET_HASH + '-')) return simWorldFailure(`failure id ${first} is not ${TICKET_HASH}-*`, 'test identity does not resolve to this cell');

      // E1: placed again after the first capsule failed — the ticket stays pinned and only its count rises.
      const again = recordFailure(TEST_ID, { kind: 'test', ref: TEST_ID, by: 'RECOVERY' }, join(root, 'inbox'), 1_800_000_000_001);
      const rows = failures(join(root, 'inbox'));
      ctx.recorder.event('re-placed', { again, rows: rows.length, count: rows[0]?.count });
      if (again !== first || rows.length !== 1 || rows[0]!.count !== 2) return simWorldFailure('ticket not pinned', `again=${again} rows=${rows.length}`);

      // 2) Reproduce + fix through the real MsgPost tool path (the call the failing test makes).
      const { setElanousConfigDir, resetElanousConfigDir } = await import('../../../elanous-config-dir.js');
      const { dispatchMsgPost } = await import('../../../skills/tools/ops-ledger.js');
      const oldState = process.env.ELANOUS_STATE_DIR, oldTrack = process.env.ELANOUS_TRACK;
      const state = join(root, 'state');
      let refused = '', posted: unknown;
      try {
        process.env.ELANOUS_STATE_DIR = state;
        process.env.ELANOUS_TRACK = 'OP';
        setElanousConfigDir(state);
        try { await dispatchMsgPost({ from: 'OP', to: 'TC', body: '5통 확인' }); } catch (e) { refused = String((e as Error).message); }
        posted = await dispatchMsgPost({ from: 'OP', to: 'TC', body: '5통 확인', intent: 'info' });
      } finally {
        if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
        if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
        resetElanousConfigDir();
      }
      const ok = (posted as { ok?: boolean } | undefined)?.ok;
      ctx.recorder.event('msg-post', { refused, ok });
      if (!refused.startsWith(REFUSAL)) return simWorldFailure(`old call not refused as ${REFUSAL}: ${refused || 'accepted'}`, 'the main failure no longer reproduces this way');
      if (ok !== true) return simWorldFailure('info acknowledgement was not posted', JSON.stringify(posted));

      // 3) The test on this checkout makes the fixed call.
      const src = readFileSync(join(repo, TEST_FILE), 'utf8');
      const fixed = src.includes(FIXED_CALL);
      ctx.recorder.event('test-source', { fixed });
      if (!fixed) return simWorldFailure('test still posts the OP acknowledgement without intent info', TEST_FILE);
      return { ok: true };
    },
  },
];
