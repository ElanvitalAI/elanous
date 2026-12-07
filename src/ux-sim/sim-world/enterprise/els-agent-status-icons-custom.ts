// SIM-WORLD enterprise · ELS-AGENT-STATUS-ICONS-CUSTOM (0.4.8 P1 · UX)
// Drives the real src/els/status-icons.ts code path against a fake device in ctx.universeRoot and
// checks each done-when line against independent literals across 5 seeds:
//  - exactly 7 fixed status keys with the default emoji glyphs;
//  - every ledger seat state is judged once through the single canonical status-vocab table
//    (wordOfSeatState → AGENT_STATUS_KEY_OF_WORD), with the approval wait reading needs-you;
//  - federation.yaml agents.statusIcons accepts only the 7 keys — an unknown key warns in English
//    naming federation.yaml:line;
//  - the three built-in sets (dots · activity · faces) and agents.statusIconSet selection, with
//    per-key overrides still winning;
//  - working blinks on ONE shared timer.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SEAT_STATES } from '../../../agent-events/protocol.js';
import {
  AGENT_STATUS_ICON_SET_NAMES,
  AGENT_STATUS_ICON_SETS,
  AGENT_STATUS_KEY_OF_WORD,
  AGENT_STATUS_KEYS,
  agentStatusFromSeatState,
  DEFAULT_AGENT_STATUS_ICONS,
  parseFederationStatusIconsYaml,
  renderAgentStatusIcon,
  SharedBlinkClock,
} from '../../../els/status-icons.js';
import { wordOfSeatState } from '../../../els/status-vocab.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsAgentStatusIconsCustom(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;

  // Done-when 1: exactly the 7 fixed keys with the default glyphs (independent literals).
  if (
    AGENT_STATUS_KEYS.length !== 7 ||
    AGENT_STATUS_KEYS.join(',') !== 'working,needs-you,blocked,stalled,idle,failed,offline'
  ) {
    return fail('expected-7-fixed-status-keys', { keys: AGENT_STATUS_KEYS });
  }
  const defaultGlyphs = [
    ['working', '🟢'],
    ['needs-you', '🙋'],
    ['blocked', '🟡'],
    ['stalled', '⏸'],
    ['idle', '💤'],
    ['failed', '🔴'],
    ['offline', '⚫'],
  ] as const;
  for (const [key, glyph] of defaultGlyphs) {
    if (renderAgentStatusIcon(key, DEFAULT_AGENT_STATUS_ICONS, 0) !== glyph) {
      return fail('default-glyph-mismatch', { key, glyph: renderAgentStatusIcon(key, DEFAULT_AGENT_STATUS_ICONS, 0) });
    }
  }
  if (renderAgentStatusIcon('working', DEFAULT_AGENT_STATUS_ICONS, 1) !== '🟩') {
    return fail('default-working-blink-frame-mismatch', { frame: renderAgentStatusIcon('working', DEFAULT_AGENT_STATUS_ICONS, 1) });
  }

  // Done-when 2: judged once from the ledger event through the single status-vocab word table.
  for (const state of SEAT_STATES) {
    if (state === 'WAITING_APPROVAL') continue;
    const expected = AGENT_STATUS_KEY_OF_WORD[wordOfSeatState(state)];
    const got = agentStatusFromSeatState(state, true);
    if (got !== expected) {
      return fail('status-not-judged-by-single-status-vocab-table', { state, got, expected });
    }
  }
  if (agentStatusFromSeatState('WAITING_APPROVAL', true) !== 'needs-you') {
    return fail('approval-wait-not-needs-you', { got: agentStatusFromSeatState('WAITING_APPROVAL', true) });
  }
  if (agentStatusFromSeatState('FAILED', true) !== 'failed') {
    return fail('failed-seat-state-mismatch', { got: agentStatusFromSeatState('FAILED', true) });
  }
  if (agentStatusFromSeatState('WORKING', false) !== 'offline') {
    return fail('unreachable-not-offline', { got: agentStatusFromSeatState('WORKING', false) });
  }

  // Done-when 3: three built-in sets, each covering all 7 keys.
  if (AGENT_STATUS_ICON_SET_NAMES.join(',') !== 'dots,activity,faces') {
    return fail('expected-3-builtin-sets', { names: AGENT_STATUS_ICON_SET_NAMES });
  }
  for (const name of AGENT_STATUS_ICON_SET_NAMES) {
    if (Object.keys(AGENT_STATUS_ICON_SETS[name]).length !== 7) {
      return fail('builtin-set-must-cover-7-keys', { name, keys: Object.keys(AGENT_STATUS_ICON_SETS[name]) });
    }
  }

  // Done-when 4: federation.yaml on a fake device in the universe root — built-in set selection,
  // per-key override, and unknown keys rejected with an English file:line error.
  const fedPath = join(ctx.universeRoot, 'federation.yaml');
  const fedYaml = [
    'agents:',
    '  statusIconSet: dots',
    '  statusIcons:',
    '    working: ["⚡", "✨"]',
    `    unknown-s${seed}: "🚫"`,
  ].join('\n') + '\n';
  writeFileSync(fedPath, fedYaml);
  const parsed = parseFederationStatusIconsYaml(readFileSync(fedPath, 'utf8'));
  if (parsed.warnings.length !== 1) {
    return fail('expected-one-unknown-key-warning', { warnings: parsed.warnings });
  }
  if (!parsed.warnings[0]!.includes(`unknown-s${seed}`) || !parsed.warnings[0]!.includes('federation.yaml:5')) {
    return fail('unknown-key-warning-must-name-file-line', { warning: parsed.warnings[0] });
  }
  if (parsed.set !== 'dots') {
    return fail('builtin-set-not-selected', { set: parsed.set });
  }
  const idleGlyph = renderAgentStatusIcon('idle', parsed.icons, 0);
  const stalledGlyph = renderAgentStatusIcon('stalled', parsed.icons, 0);
  const needsYouGlyph = renderAgentStatusIcon('needs-you', parsed.icons, 0);
  if (idleGlyph !== '⚪' || stalledGlyph !== '🟤' || needsYouGlyph !== '🔵') {
    return fail('dots-set-glyph-mismatch', { idleGlyph, stalledGlyph, needsYouGlyph });
  }

  // Done-when 5: working blinks on ONE shared timer; the override carries the blink pair.
  const clock = new SharedBlinkClock(600, () => () => {}); // 출처: ELS-AGENT-STATUS-ICONS-CUSTOM single blink timer
  const phases: number[] = [];
  const unsub1 = clock.subscribe((p) => phases.push(p), true);
  const unsub2 = clock.subscribe(() => {}, true);
  if (clock.activeTimerCount() !== 1) {
    unsub1();
    unsub2();
    clock.dispose();
    return fail('expected-single-shared-blink-timer', { timers: clock.activeTimerCount() });
  }
  const f0 = renderAgentStatusIcon(agentStatusFromSeatState('WORKING', true), parsed.icons, clock.phase());
  clock.advance();
  const f1 = renderAgentStatusIcon(agentStatusFromSeatState('WORKING', true), parsed.icons, clock.phase());
  const offlineGlyph = renderAgentStatusIcon(agentStatusFromSeatState('WORKING', false), parsed.icons, clock.phase());
  unsub1();
  unsub2();
  clock.dispose();
  if (f0 !== '⚡' || f1 !== '✨' || offlineGlyph !== '⚫' || clock.activeTimerCount() !== 0) {
    return fail('status-icon-render-mismatch', { f0, f1, offlineGlyph, timers: clock.activeTimerCount() });
  }

  ctx.recorder.event('sup:els-agent-status-icons-custom', {
    seed,
    engine: ctx.engine,
    keys: AGENT_STATUS_KEYS.length,
    set: parsed.set,
    blinkFrames: [f0, f1],
    unknownKeyError: parsed.warnings[0] ?? null,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-AGENT-STATUS-ICONS-CUSTOM',
    title: 'ELS-AGENT-STATUS-ICONS-CUSTOM: 7 fixed status icons judged once from the ledger, file:line icon overrides, 3 built-in sets, one shared blink timer across 5 seeds',
    run: sceneElsAgentStatusIconsCustom,
  },
];
