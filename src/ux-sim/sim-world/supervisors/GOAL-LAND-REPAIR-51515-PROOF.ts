import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectCodexCliSessionUsage, readCodexCliUsageLedger } from '../../../budget/codex-cli-session-usage.js';
import { simWorldScenarios as original } from './CODEX-CLI-MISSION-USAGE-LEDGER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51515-PROOF',
  title: 'Attribute resumed session usage by model and preserve unknowns',
  async run(ctx) {
    const existing = await original[0]!.run(ctx);
    if (!existing.ok) return existing;
    const stateDir = join(ctx.universeRoot, 'mixed-state');
    const home = join(ctx.universeRoot, 'mixed-home');
    const dir = join(home, 'sessions');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'rollout.jsonl');
    const token = (input: number, output: number) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, output_tokens: output, total_tokens: input + output } } } });
    const lines = [
      { type: 'session_meta', payload: { id: 'mixed' } },
      { type: 'turn_context', payload: { model: 'model-a' } }, token(100, 20),
      { type: 'turn_context', payload: { model: 'model-b' } }, token(300, 50),
    ];
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'));
    const opts = { codexHomes: [home], stateDir, logsDbPath: null };
    const first = collectCodexCliSessionUsage(opts);
    const rows = readCodexCliUsageLedger(stateDir).rows;
    if (!first.ok || first.recordedRows !== 2 || rows.length !== 2 || rows[0]?.model !== 'model-a' || rows[0]?.totalTokens !== 120 || rows[1]?.model !== 'model-b' || rows[1]?.totalTokens !== 230 || rows.some((row) => row.accountAlias !== 'unknown' || row.loginHash !== 'unknown')) return { ok: false, reason: 'mixed-model-or-unknown', diff: JSON.stringify({ first, rows }) };
    const second = collectCodexCliSessionUsage(opts);
    if (!second.ok || second.recordedRows !== 0) return { ok: false, reason: 'duplicate-collection', diff: JSON.stringify(second) };
    writeFileSync(file, '{bad json\n');
    const broken = collectCodexCliSessionUsage(opts);
    if (broken.ok || broken.errors !== 1 || broken.malformedLines !== 1) return { ok: false, reason: 'failed-read-masked', diff: JSON.stringify(broken) };
    ctx.recorder.event('mixed-model-usage', { rows: rows.length, duplicateRows: second.recordedRows, errors: broken.errors });
    return { ok: true };
  },
}];
