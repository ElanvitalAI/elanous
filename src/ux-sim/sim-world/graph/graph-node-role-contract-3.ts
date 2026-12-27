import { readFileSync } from 'node:fs';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import {
  readUnitRoleDeclarations,
  validateRoleContract,
  validateUnitRoleDeclarations,
} from '../../../../scripts/graph-units/role-contract.js';
import type { SimWorldScenario } from '../types.js';

/**
 * GRAPH-NODE-ROLE-CONTRACT-3.
 * author is a read-only observation unit: every node stays observer.
 * author-dialogue actually drives the elaboration loop, so its driver stays
 * driver even though the recipe contract is read-only — relabeling that
 * driver as a mere observer, or claiming driver on a node that only observes,
 * is rejected.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-NODE-ROLE-CONTRACT-3',
  title: 'Authoring units expose their actual driver or observer responsibilities',
  async run(ctx) {
    const authorPath = 'graphs/journey/units/author/author.yaml';
    const dialoguePath = 'graphs/journey/units/author-dialogue/author-dialogue.yaml';
    const authorYaml = oldFormText(readFileSync(authorPath, 'utf8'), authorPath);
    const dialogueYaml = oldFormText(readFileSync(dialoguePath, 'utf8'), dialoguePath);

    const authorErrors = validateUnitRoleDeclarations(authorYaml, ['done'], { observationOnly: true });
    const authorRead = readUnitRoleDeclarations(authorYaml);
    const authorDriverClaim = validateRoleContract({
      graph: authorRead.graph,
      roles: { ...authorRead.roles, observe: 'driver' },
      requiredDeliverables: ['done'],
      observationOnly: true,
      readOnlyNodes: authorRead.readOnlyNodes,
    });

    const dialogueErrors = validateUnitRoleDeclarations(dialogueYaml, ['done']);
    const dialogueRead = readUnitRoleDeclarations(dialogueYaml);
    const masked = { ...dialogueRead.roles, author: 'observer' };
    const maskedErrors = validateRoleContract({
      graph: dialogueRead.graph,
      roles: masked,
      requiredDeliverables: ['done'],
      readOnlyNodes: dialogueRead.readOnlyNodes,
    });
    const observerAsDriver = validateRoleContract({
      graph: dialogueRead.graph,
      roles: { ...dialogueRead.roles, implement: 'driver' },
      requiredDeliverables: ['done'],
      readOnlyNodes: dialogueRead.readOnlyNodes,
    });

    const summary = {
      author: { errors: authorErrors, driverRejected: authorDriverClaim.length > 0 },
      dialogue: {
        errors: dialogueErrors,
        declaredDriver: dialogueRead.roles.author,
        maskRejected: maskedErrors.length > 0,
        observerDriverRejected: observerAsDriver.length > 0,
      },
    };
    const ok = authorErrors.length === 0
      && authorDriverClaim.length > 0
      && dialogueErrors.length === 0
      && dialogueRead.roles.author === 'driver'
      && maskedErrors.length > 0
      && observerAsDriver.length > 0;
    ctx.recorder.event('graph.role-contract', { synthetic: true, summary });
    if (!ok) {
      return {
        ok: false,
        reason: 'author role declaration check failed',
        diff: JSON.stringify({
          authorErrors,
          authorDriverClaim,
          dialogueErrors,
          maskedErrors,
          observerAsDriver,
        }),
      };
    }
    return { ok: true };
  },
}];
