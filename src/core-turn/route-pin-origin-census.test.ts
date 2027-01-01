// DIR-ROUTE-PIN-COORD r1j — census of every door into the core turn. Registered cell ids are removed only on a machine
// turn, so every production caller of runCoreTurn (and every TUI startChatTurn) must say where its turn came from. This
// test lists them all: a new caller that is not in CENSUS turns it RED (register it with its origin, or carry turnOrigin).
// Origin unknown — main's verdict, nothing removed — is reachable only from the doors in UNKNOWN_ONLY.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INPUT_SOURCE_KINDS } from '../input/input-source-kind.js';
import { coreTurnOriginOf, coreTurnOriginOfInputSource } from './run-core-turn.js';

const ROOT = join(import.meta.dir, '..', '..');
const CALL_RUN_CORE_TURN = /\brunCoreTurn\(/;
const CALL_START_CHAT_TURN = /\bstartChatTurn\(/;

/** Production callers of runCoreTurn(…) → how the turn's origin reaches it. ux-sim scenes are simulations (SIM). */
const CENSUS: Record<string, { calls: number; origin: string; carrier: RegExp }> = {
  'src/session/chat.ts': { calls: 1, origin: 'TUI MessageSource from.kind (human/system/agent) · queue-notice head', carrier: /turnOrigin: coreTurnOriginOf\(opts\.from\?\.kind\)/ },
  'src/boot/daemon-prompt-turn.ts': { calls: 1, origin: 'daemon request.source (input_source)', carrier: /coreTurnOriginOfInputSource\(request\.source\?\.kind\)/ },
  'src/acp/core-turn-bridge.ts': { calls: 1, origin: 'ACP _meta.input_source', carrier: /coreTurnOriginOfInputSource\(readInputSourceMeta\(turnCtx\.promptMeta/ },
  'src/acp/multi-llm-bridge.ts': { calls: 1, origin: 'ACP _meta.input_source', carrier: /coreTurnOriginOfInputSource\(readInputSourceMeta\(turnCtx\.promptMeta/ },
  'src/actions/run.ts': { calls: 1, origin: 'machine (one-shot text transform action)', carrier: /turnOrigin: 'machine'/ },
  'src/autopilot/elanous-builtin-runner.ts': { calls: 1, origin: 'machine (autopilot drives its own turns)', carrier: /turnOrigin: 'machine'/ },
  'src/core-turn/run-core-turn.ts': { calls: 2, origin: 'inherits ctx (ordinaryCtx = { ...ctx } · the answer that begins beside the decision: EARLY_ANSWER)',
    carrier: /beginEarlyAnswer\(ctx, streamLLMWithTools, \(held, stream\) => runCoreTurn\(held, [\s\S]*const ordinaryCtx = \{\s*\.\.\.ctx,/ },
};
const SIM_PREFIX = 'src/ux-sim/';
/** run-goal-loop calls the core turn as `opts.runTurn ?? runCoreTurn` with the caller's ctx spread — origin inherited. */
const GOAL_LOOP = { file: 'src/core-turn/run-goal-loop.ts', carrier: /const runTurn = opts\.runTurn \?\? runCoreTurn;/ };

/** The early answer runs the core turn with the caller's ctx spread — origin inherited. */
const EARLY_ANSWER = { file: 'src/core-turn/early-answer.ts', carrier: /const held: CoreTurnContext = \{\s*\.\.\.ctx,/ };

/** TUI startChatTurn(…) call sites → origin. The 2-argument ones open a mail-notice turn: the notice head is on the text. */
const TUI_START_CHAT_TURN: Record<string, Array<{ needle: RegExp; origin: string }>> = {
  'src/tui/entry.ts': [
    { needle: /started = startChatTurn\(text, status\);/, origin: 'queue-notice (intake-ack wrapper · withQueueNoticeContext head)' },
    { needle: /startChatTurn\(event\.text, continueBanner\('scheduled'\), \{ kind: 'system', origin: 'scheduled' \}\)/, origin: 'machine (scheduled wake)' },
    { needle: /startChatTurn\(turnText, banner, from, workReferences\)/, origin: 'same from as the retried turn' },
    { needle: /startChatTurn\(request\.input, request\.from \? agentTurnBanner\(request\.from\) : continueBanner\(request\.origin, request\.reason\),/, origin: 'machine (internal turn: request.from ?? { kind: system, origin })' },
    { needle: /startChatTurn\(submittedFull, undefined, \{ kind: 'human' \}\)/, origin: 'human (person submit)' },
  ],
  'src/tui/external-event-one-wire.ts': [
    { needle: /input\.startChatTurn\(input\.opened\.text, `\[notice · /, origin: 'queue-notice' },
  ],
};

/** Origin unknown → nothing removed (main's verdict). Only these doors can produce it. */
const UNKNOWN_ONLY = ['daemon /prompt with source daemon-api', 'daemon /prompt without source', 'ACP prompt without _meta.input_source',
  'TUI turn without from and without a notice head (none in production — see TUI_START_CHAT_TURN)'];

function sourceFiles(): string[] {
  return [...new Bun.Glob('src/**/*.ts').scanSync({ cwd: ROOT })].filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.d.ts')).sort();
}
function callLines(file: string, re: RegExp): string[] {
  return readFileSync(join(ROOT, file), 'utf8').split('\n')
    .filter((line) => re.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) && !/function runCoreTurn\(|function startChatTurn\(/.test(line));
}

test('every production runCoreTurn caller is in the census and carries its origin (new caller → RED)', () => {
  const found: Record<string, number> = {};
  let sims = 0;
  for (const file of sourceFiles()) {
    const n = callLines(file, CALL_RUN_CORE_TURN).length;
    if (!n) continue;
    if (file.startsWith(SIM_PREFIX)) { sims += n; continue; }
    found[file] = n;
  }
  console.log(`[route-pin-census] runCoreTurn callers ${JSON.stringify(found)} · ux-sim ${sims}`);
  expect(found).toEqual(Object.fromEntries(Object.entries(CENSUS).map(([f, c]) => [f, c.calls])));
  for (const [file, c] of Object.entries(CENSUS)) {
    expect(c.carrier.test(readFileSync(join(ROOT, file), 'utf8'))).toBe(true);
    console.log(`[route-pin-census] ${file} → ${c.origin}`);
  }
  expect(GOAL_LOOP.carrier.test(readFileSync(join(ROOT, GOAL_LOOP.file), 'utf8'))).toBe(true);
  expect(EARLY_ANSWER.carrier.test(readFileSync(join(ROOT, EARLY_ANSWER.file), 'utf8'))).toBe(true);
});

test('every TUI startChatTurn call site is in the census with its origin (new call site → RED)', () => {
  for (const file of sourceFiles()) {
    if (!file.startsWith('src/tui/')) continue;
    const lines = callLines(file, CALL_START_CHAT_TURN);
    if (!lines.length) continue;
    const known = TUI_START_CHAT_TURN[file];
    expect(known, `unregistered startChatTurn caller ${file}`).toBeDefined();
    expect(lines.length).toBe(known!.length);
    for (const line of lines) {
      const hit = known!.find((k) => k.needle.test(line));
      expect(hit, `unregistered startChatTurn call: ${file}: ${line.trim()}`).toBeDefined();
      console.log(`[route-pin-census] ${file}: ${hit!.origin}`);
    }
  }
});

test('origin tables: input sources and message sources map as declared; unknown comes only from UNKNOWN_ONLY', () => {
  const table = Object.fromEntries(INPUT_SOURCE_KINDS.map((kind) => [kind, coreTurnOriginOfInputSource(kind) ?? 'unknown']));
  console.log(`[route-pin-census] input_source → origin ${JSON.stringify(table)}`);
  expect(Object.entries(table).filter(([, o]) => o === 'unknown').map(([k]) => k)).toEqual(['daemon-api']);
  expect(table.scheduled).toBe('machine');
  expect(table['llm-tool']).toBe('machine');
  expect(coreTurnOriginOfInputSource(null)).toBeUndefined();
  expect([coreTurnOriginOf('human'), coreTurnOriginOf('system'), coreTurnOriginOf('agent'), coreTurnOriginOf(undefined)])
    .toEqual(['human', 'machine', 'machine', undefined]);
  console.log(`[route-pin-census] unknown-origin doors ${JSON.stringify(UNKNOWN_ONLY)}`);
});
