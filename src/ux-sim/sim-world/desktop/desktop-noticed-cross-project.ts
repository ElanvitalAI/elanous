// Done when: a relevant memory from another project appears in the Home Noticed panel.
// Done when: the displayed suggestion identifies its source and target projects and its evidence.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateCrossProjectProposals, ingestExternalCliSessions, listCrossProjectProposals } from '../../../context-bus/cross-project-memory.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { handleDesktopHome } from '../../../nexus/api/desktop-home-route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-NOTICED-CROSS-PROJECT',
  title: 'Cross-project memory suggestions preserve source and target context',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'cross-project');
    const stateRoot = join(root, 'state');
    const sessions = join(root, 'sessions');
    const source = join(root, 'invoice');
    const target = join(root, 'payroll');
    mkdirSync(sessions, { recursive: true });
    mkdirSync(source, { recursive: true });
    mkdirSync(target, { recursive: true });
    writeFileSync(join(sessions, 'invoice.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'invoice-session', cwd: source } }),
      JSON.stringify({ type: 'response_item', payload: { role: 'assistant', content: 'Decision: Excel payroll CSV export requires UTF-8 BOM to prevent corruption.' } }),
    ].join('\n') + '\n');
    ctx.recorder.step('ingest-memory');
    const ingested = ingestExternalCliSessions(stateRoot, { codexRoots: [sessions], claudeRoots: [] });
    ctx.recorder.event('memory-ingested', { discovered: ingested.discovered, ingested: ingested.ingested });
    if (ingested.ingested !== 1) return { ok: false, reason: 'fixture memory was not ingested', diff: `expected one ingested memory; observed ${ingested.ingested}` };
    ctx.recorder.step('generate-proposal');
    generateCrossProjectProposals({ stateRoot, targetProjectPath: target, contextText: 'Excel payroll CSV export', now: new Date('2026-12-03T00:00:00.000Z') });
    const proposals = listCrossProjectProposals(stateRoot);
    ctx.recorder.event('proposals', { proposals });
    if (proposals.length !== 1) return { ok: false, reason: 'relevant memory did not generate a proposal', diff: `expected one proposal; observed ${proposals.length}` };
    ctx.recorder.step('desktop-home');
    const ledger = new DecisionLedger({ stateDir: stateRoot });
    const deps = {
      authorize: () => true,
      stateRoot,
      listCrossProjectProposals: () => listCrossProjectProposals(stateRoot),
      listOpenDecisions: async () => {
        const answer = await handleDecisions(new Request('http://localhost/v1/decisions?status=open'), { authorize: () => true, ledger, signer: null });
        if (!answer.ok) throw new Error(`decisions ${answer.status}`);
        return ((await answer.json()) as { decisions: [] }).decisions;
      },
    };
    const previousStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    let response: Response;
    try {
      response = await handleDesktopHome(new Request('http://localhost/v1/desktop/home'), deps);
    } finally {
      if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousStateDir;
    }
    const body = await response.json() as { noticed: { items: Array<{ sourceProject?: { name?: string }; targetProject?: { name?: string }; evidence?: { excerpt?: string } }> } };
    ctx.recorder.event('home-noticed', { status: response.status, noticed: body.noticed });
    if (body.noticed.items.length !== 1) return { ok: false, reason: 'Home Noticed does not display cross-project memory proposals', diff: `expected one Home Noticed suggestion; observed ${body.noticed.items.length}` };
    const suggestion = body.noticed.items[0];
    if (suggestion?.sourceProject?.name !== 'invoice' || suggestion.targetProject?.name !== 'payroll' || suggestion.evidence?.excerpt !== 'Decision: Excel payroll CSV export requires UTF-8 BOM to prevent corruption.') {
      return { ok: false, reason: 'Home suggestion lacks source target or memory evidence', diff: `expected invoice → payroll with the original memory; observed ${JSON.stringify(suggestion)}` };
    }
    return { ok: true };
  },
}];
