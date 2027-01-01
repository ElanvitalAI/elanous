import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words.js';
import { handleDesktopElanCards } from '../../../nexus/api/desktop-elan-cards.js';
import { DESKTOP_ELAN_CARDS_PATH, ELS_AGENTS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';

const STAFF_IDS = ['dsp', 'guardian', 'judge-butler', 'review-loop', 'run-doctor', 'tc-super-agent'] as const;

function setupStaffAgents(agentsDir: string): void {
  for (const id of STAFF_IDS) {
    mkdirSync(join(agentsDir, id), { recursive: true });
    writeFileSync(join(agentsDir, id, 'agent.yaml'), `mode: resident\ngoal: Duty for ${id}\nelan: {}\n`);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGENTS-PAGE-HIDES-HEADQUARTERS-STAFF',
  title: 'Customers never see headquarters staff cards and see plain empty states on /app/agents and /app/vault',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, `seed-${ctx.seed}`);
    const agentsDir = join(stateRoot, 'definitions');
    setupStaffAgents(agentsDir);

    const nonOperatorCases: readonly { label: string; owner: boolean; federation: boolean }[] = ctx.seed % 2 === 1
      ? [
          { label: 'customer-neither', owner: false, federation: false },
          { label: 'owner-no-federation', owner: true, federation: false },
          { label: 'federation-not-owner', owner: false, federation: true },
        ]
      : [
          { label: 'federation-not-owner', owner: false, federation: true },
          { label: 'owner-no-federation', owner: true, federation: false },
          { label: 'customer-neither', owner: false, federation: false },
        ];

    // C1: A computer that is not a confirmed headquarters operator gets no staff card from the service and sees none on the page.
    for (const entry of nonOperatorCases) {
      const res = handleDesktopElanCards(new Request(new URL(DESKTOP_ELAN_CARDS_PATH, 'http://device')), {
        authorize: () => true,
        stateRoot,
        agentsDir,
        ownerProof: () => entry.owner,
        federation: entry.federation,
      } as Parameters<typeof handleDesktopElanCards>[1]);
      if (!res.ok) return { ok: false, diff: `HTTP ${res.status}`, reason: `C1 (${entry.label}): expected 200` };
      const body = await res.json() as { cards: Array<{ id: string }> };
      if (body.cards.length > 0) {
        return {
          ok: false,
          diff: JSON.stringify(body.cards.map(c => c.id)),
          reason: `C1 (${entry.label}): non-operator received staff cards`,
        };
      }
    }

    // E2: The operator signal cannot be read: the staff cards are left out (fail-closed, no 500).
    const unreadableRes = handleDesktopElanCards(new Request(new URL(DESKTOP_ELAN_CARDS_PATH, 'http://device')), {
      authorize: () => true,
      stateRoot,
      agentsDir,
      ownerProof: () => { throw new Error('operator signal unreadable'); },
      federation: true,
    } as Parameters<typeof handleDesktopElanCards>[1]);
    if (!unreadableRes.ok) {
      return { ok: false, diff: `HTTP ${unreadableRes.status}`, reason: 'E2: unreadable operator signal should fail closed with 200 empty cards' };
    }
    const unreadableBody = await unreadableRes.json() as { cards: Array<{ id: string }> };
    if (unreadableBody.cards.length > 0) {
      return { ok: false, diff: JSON.stringify(unreadableBody.cards.map(c => c.id)), reason: 'E2: unreadable operator signal leaked staff cards' };
    }

    // C1 + C2 on /app/agents (non-operator, no els server running).
    const agentsPage = await renderPwa('../../../../apps/pwa/src/components/agents/agents-list.tsx', 'AgentsList', async (path, method) => {
      if (path === ELS_AGENTS_PATH) {
        return new Error('els: no els server is running — start it with `els serve`');
      }
      if (path === DESKTOP_ELAN_CARDS_PATH) {
        const response = handleDesktopElanCards(new Request(new URL(path, 'http://device'), { method }), {
          authorize: () => true,
          stateRoot,
          agentsDir,
          ownerProof: () => false,
          federation: false,
        } as Parameters<typeof handleDesktopElanCards>[1]);
        return response.json();
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    try {
      const agentsText = textOf(agentsPage.doc, 'body');
      ctx.recorder.event('desktop.agents.customer', { agentsText });
      for (const staffId of STAFF_IDS) {
        if (agentsText.includes(staffId)) {
          return { ok: false, diff: agentsText, reason: `C1: /app/agents showed staff card ${staffId} to customer` };
        }
      }
      if (agentsPage.doc.querySelector('[role="alert"]')) {
        return { ok: false, diff: agentsText, reason: 'C2: /app/agents showed a red alert when no els server is running' };
      }
      if (/els serve|no els server/i.test(agentsText)) {
        return { ok: false, diff: agentsText, reason: 'C2: /app/agents showed els command/error text' };
      }
      const emptyAgentsEn = 'No agent is open on this computer now. Open Terminal to start one.';
      if (!agentsText.includes(emptyAgentsEn)) {
        return { ok: false, diff: agentsText, reason: 'C2: /app/agents missing plain empty sentence' };
      }
      if (screenWords(emptyAgentsEn, true) === emptyAgentsEn) {
        return { ok: false, diff: emptyAgentsEn, reason: 'C2: missing Korean translation for empty agents sentence' };
      }
    } finally {
      await agentsPage.close();
    }

    // C2 on /app/vault without a notes folder.
    const vaultPage = await renderPwa('../../../../apps/pwa/src/components/vault/VaultPanel.tsx', 'VaultPanel', async (path) => {
      if (path === '/v1/vault/info') return { available: false, source: 'none' };
      throw new Error(`Unexpected vault request: ${path}`);
    });
    try {
      vaultPage.doc.querySelector('details')?.remove(); // folded: for the person who set up this computer
      const vaultText = textOf(vaultPage.doc, 'body');
      ctx.recorder.event('desktop.vault.empty', { vaultText });
      if (/config\.json|obsidian\.vault|source:/i.test(vaultText)) {
        return { ok: false, diff: vaultText, reason: 'C2: /app/vault exposed a file name or internal source' };
      }
      if (/금고|자격|credential|\bkeys?\b/i.test(vaultText)) {
        return { ok: false, diff: vaultText, reason: 'C2: /app/vault looked like the place of the keys' };
      }
      const settingsLink = vaultPage.doc.querySelector('a[href="/utility?id=notes"]');
      if (!settingsLink) {
        return { ok: false, diff: vaultText, reason: 'C2: /app/vault did not offer the notes of Utilities' };
      }
      const notesDescEn = 'No Obsidian vault is connected. Notes in Utilities reads any folder you choose.';
      if (!vaultText.includes(notesDescEn)) {
        return { ok: false, diff: vaultText, reason: 'C2: /app/vault missing plain description of what it is for' };
      }
      if (screenWords(notesDescEn, true) === notesDescEn) {
        return { ok: false, diff: notesDescEn, reason: 'C2: missing Korean translation for empty notes description' };
      }
    } finally {
      await vaultPage.close();
    }

    // E1: A confirmed headquarters operator still sees the staff cards.
    const operatorPage = await renderPwa('../../../../apps/pwa/src/components/agents/agents-list.tsx', 'AgentsList', async (path, method) => {
      if (path === ELS_AGENTS_PATH) return { hosts: [], agents: [], counts: { live: 0, asking: 0, unread: 0, stale: 0, down: 0 } };
      if (path === DESKTOP_ELAN_CARDS_PATH) {
        const response = handleDesktopElanCards(new Request(new URL(path, 'http://device'), { method }), {
          authorize: () => true,
          stateRoot,
          agentsDir,
          ownerProof: () => true,
          federation: true,
        } as Parameters<typeof handleDesktopElanCards>[1]);
        return response.json();
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    try {
      const operatorText = textOf(operatorPage.doc, 'body');
      ctx.recorder.event('desktop.agents.operator', { operatorText });
      for (const staffId of STAFF_IDS) {
        if (!operatorPage.doc.querySelector(`[data-elan-card="${staffId}"]`)) {
          return { ok: false, diff: operatorText, reason: `E1: confirmed operator did not see staff card ${staffId}` };
        }
      }
      const folded = operatorPage.doc.querySelector('[data-headquarters-staff]');
      if (!folded || folded.hasAttribute('open')) return { ok: false, diff: operatorText, reason: 'E1: the staff of headquarters should wait below, folded' };
    } finally {
      await operatorPage.close();
    }

    return { ok: true };
  },
}];
