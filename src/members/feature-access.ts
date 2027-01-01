// The same table and answers as feature-access-rules.ts, with the plan saved on this computer. Web pages import the rules file.
import { mayUseFeature as decide, type FeatureDecision, type FeatureViewer } from './feature-access-rules.js';
import { companyWorkspaceOnThisComputer, companyWorkspaceView, planOnThisComputer } from './studio-access.js';

export * from './feature-access-rules.js';

export function mayUseFeature(id: string, who: FeatureViewer = {}): FeatureDecision {
  const studioId = who.studioId;
  const company = who.memberId !== undefined && who.companyWorkspace === undefined && studioId
    ? { companyWorkspace: companyWorkspaceView(who.workspaceStore ?? companyWorkspaceOnThisComputer(), who.memberId, studioId), studioId }
    : {};
  return decide(id, { ...who, ...company, plan: who.plan ?? planOnThisComputer });
}
