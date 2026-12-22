// Reproduced findings enter the real board, pinned until a repair-specific proof contract is supplied.
import policy from '../../graphs/policies/browser-playtest.yaml';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { addItem, checklistDevVersion, listChecklist } from '../release-loop/checklist.js';
import { assignedVersions } from '../release-loop/feature-store.js';
import { parseBugCard, type BugCard } from './browser-playtest.js';

export function registerPlaytestCell(card: BugCard): string {
  try { return register(card); }
  catch (error) {
    debug.log('browser.playtest', 'cell-registration-failed', { bugId: card.id, retry: 'Replay the recipe after repairing board access.' });
    throw error;
  }
}

function register(card: BugCard): string {
  if (!parseBugCard(card) || card.status !== 'open') throw new Error('Only a reproduced bug can enter the board.');
  const body = JSON.stringify(card, null, 2);
  if (redactSecretText(body) !== body) throw new Error('Remove secrets from the bug recipe before filing.');
  const { owner, priority } = policy.playtest.board;
  if (typeof owner !== 'string' || !owner.trim() || !['P0', 'P1', 'P2'].includes(priority))
    throw new Error('Invalid playtest board policy.');
  const id = `BROWSER-${card.id.toUpperCase()}`;
  const source = `browser-playtest:${card.id}`;
  const version = checklistDevVersion();
  const existing = () => [...new Set([version, ...assignedVersions()])]
    .flatMap(v => listChecklist(v).items).find(item => item.id === id);
  const reuse = () => {
    const found = existing();
    if (!found) return false;
    if (found.source !== source) throw new Error(`Board cell collision: ${id}`);
    debug.log('browser.playtest', 'cell-reused', { id, bugId: card.id });
    return true;
  };
  if (reuse()) return id;
  try {
    addItem(version, {
      id, title: `Repair browser bug: ${card.title}`, owner, priority, source,
      dispatchKind: 'decision', disposition: 'block',
      origin: { by: 'generator', generator: 'browser-playtest', purpose: 'work' },
      body: `Reproduced browser bug. Supply a repair-specific proof contract before dispatch.\n\n${body}`,
      doneCriterion: 'Replay the saved recipe after the repair; its expectation must hold. Include a regression scene.',
    });
  } catch (error) {
    // A competing writer may have committed this recipe after the read. Never swallow other failures.
    if (reuse()) return id;
    throw error;
  }
  debug.log('browser.playtest', 'cell-registered', { id, bugId: card.id, version });
  return id;
}
