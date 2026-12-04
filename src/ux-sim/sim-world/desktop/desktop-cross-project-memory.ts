// DESKTOP-CROSS-PROJECT-MEMORY: one persisted, source-linked proposal in B from A's CLI evidence.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateCrossProjectProposals, ingestExternalCliSessions, listCrossProjectProposals } from '../../../context-bus/cross-project-memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CROSS-PROJECT-MEMORY',
  title: 'A project A evidence produces one linked proposal card in project B',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const codexDir = join(home, '.codex', 'sessions', '2026', '12', '01');
    const claudeDir = join(home, '.claude', 'projects', '-work-proj-erp');
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(codexDir, { recursive: true });
    mkdirSync(claudeDir, { recursive: true });
    const codexFile = join(codexDir, 'codex-inv-001.jsonl');
    const claudeFile = join(claudeDir, 'claude-erp-001.jsonl');
    const codexRaw = [
      JSON.stringify({ type: 'session_meta', timestamp: '2026-12-01T01:00:00.000Z', payload: { id: 'codex-inv-001', cwd: '/work/proj-invoice' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T01:02:00.000Z', payload: { role: 'assistant', content: [{ type: 'output_text', text: 'Failure: Windows Excel payroll CSV breaks without UTF-8 BOM. Decision: use UTF-8 BOM for payroll CSV export.' }] } }),
    ].join('\n') + '\n';
    const claudeRaw = [
      JSON.stringify({ type: 'user', sessionId: 'claude-erp-001', cwd: '/work/proj-erp', timestamp: '2026-12-01T03:00:00.000Z', message: { role: 'user', content: 'Build payroll CSV export for Windows Excel.' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-erp-001', cwd: '/work/proj-erp', timestamp: '2026-12-01T03:01:00.000Z', message: { role: 'assistant', content: 'Decision: implement payroll CSV export.' } }),
    ].join('\n') + '\n';
    writeFileSync(codexFile, codexRaw);
    writeFileSync(claudeFile, claudeRaw);
    const ingest = ingestExternalCliSessions(stateRoot, { codexRoots: [join(home, '.codex', 'sessions')], claudeRoots: [join(home, '.claude', 'projects')], now: new Date('2026-12-01T04:00:00.000Z') });
    const cards = generateCrossProjectProposals({ stateRoot, targetProjectPath: '/work/proj-erp', contextText: 'Windows Excel payroll CSV export encoding', now: new Date('2026-12-01T04:10:00.000Z') });
    const receipt = listCrossProjectProposals(stateRoot, '/work/proj-erp');
    ctx.recorder.event('desktop.cross-project-memory', { discovered: ingest.discovered, ingested: ingest.ingested, cards, receipt });
    // One done-when: exactly one persisted B proposal, grounded in A's actual session.
    const card = receipt[0];
    const ok = ingest.discovered === 2 && ingest.ingested === 2 && cards.length === 1 && receipt.length === 1
      && readFileSync(codexFile, 'utf8') === codexRaw && readFileSync(claudeFile, 'utf8') === claudeRaw
      && card?.sourceProject.path === '/work/proj-invoice' && card.targetProject.path === '/work/proj-erp'
      && card.evidence.source === 'codex' && card.evidence.sessionId === 'codex-inv-001'
      && card.evidence.sessionFile === codexFile
      && card.evidence.link === `session://codex/proj-invoice/codex-inv-001?file=${encodeURIComponent(codexFile)}`
      && card.evidence.excerpt.includes('UTF-8 BOM') && card.matchedTerms.includes('payroll') && card.matchedTerms.includes('csv');
    if (!ok) return { ok: false, diff: 'Expected one persisted project B proposal with project A session evidence; see recorded observations.' };
    return { ok: true };
  },
}];
