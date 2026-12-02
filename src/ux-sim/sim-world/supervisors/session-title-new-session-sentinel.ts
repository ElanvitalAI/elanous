// SIM-WORLD supervisors · SESSION-TITLE-NEW-SESSION-SENTINEL:
// Verifies appendMessage, replaceSessionHistory, and legacy index reads never show "(new session)" for sessions with turns.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  adoptSession,
  appendMessage,
  createSession,
  listSessions,
  replaceSessionHistory,
} from '../../../session/index.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `sessions-s${ctx.seed}`);
  const ts = new Date(1_800_000_000_000 + ctx.seed * 60_000).toISOString();

  const s1 = createSession({ source: 'cli' }, root);
  appendMessage(s1.id, { role: 'user', content: '   ', ts }, root);
  const s1After = appendMessage(
    s1.id,
    { role: 'user', content: `Deploy audit seed-${ctx.seed}`, ts },
    root,
  );

  const s2 = replaceSessionHistory(
    `adopted-s${ctx.seed}`,
    [
      { role: 'user', content: `Adopted TUI seed-${ctx.seed}`, ts },
      { role: 'assistant', content: 'Done.', ts },
    ],
    root,
  );

  adoptSession(`legacy-s${ctx.seed}`, { source: 'tui' }, root);
  writeFileSync(
    join(root, `legacy-s${ctx.seed}.jsonl`),
    `${JSON.stringify({ role: 'user', content: `Healed legacy seed-${ctx.seed}`, ts })}\n`,
    'utf-8',
  );
  const idxPath = join(root, 'index.json');
  const idx = JSON.parse(readFileSync(idxPath, 'utf-8')) as Array<Record<string, unknown>>;
  for (const row of idx) {
    if (row.id === `legacy-s${ctx.seed}`) {
      row.messageCount = 1;
      row.title = '(new session)';
    }
  }
  writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n', 'utf-8');

  const listed = listSessions({}, root);
  const byId = new Map(listed.map((m) => [m.id, m.title]));

  const obs = {
    appendTitled: s1After.title === `Deploy audit seed-${ctx.seed}`,
    replaceTitled: s2.title === `Adopted TUI seed-${ctx.seed}`,
    legacyHealed: byId.get(`legacy-s${ctx.seed}`) === `Healed legacy seed-${ctx.seed}`,
    anyStuckPlaceholder: listed.some((m) => m.messageCount > 0 && m.title === '(new session)'),
  };
  ctx.recorder.event('sup:session-title-new-session-sentinel', obs);

  const want = {
    appendTitled: true,
    replaceTitled: true,
    legacyHealed: true,
    anyStuckPlaceholder: false,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'session-title-new-session-sentinel-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SESSION-TITLE-NEW-SESSION-SENTINEL',
    title:
      'Sessions with turns derive titles on append, history rewrite, and legacy picker reads instead of staying stuck on (new session)',
    run: runScene,
  },
];
