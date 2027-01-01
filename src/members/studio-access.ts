// STUDIO-ACCESS-ONE-QUESTION — who may open a studio or one of its features. The app, the chat, a weave and the command line all
// ask here (내부 문서 `STUDIOS` §5).
//   Two different things close a studio. A PLAN is about money: it is asked only while paid plans are open (studio-access.yaml).
//   COMPANY and HIDDEN are about who the studio is for: they hold with or without paid plans.
// The plan comes from a file on this computer, which a person can edit: before anything is sold the server has to sign it. Money
// we pay for (class codes, gift codes, the member server) is limited where it is spent, not here.
import type { StudioDeclaration } from '../plugins/core/studio.js';
import { companyWorkspaceView, createCompanyWorkspaceStore, type CompanyWorkspaceStore } from './company-workspace.js';

export { companyWorkspaceView, createCompanyWorkspaceStore };
import { mayUseStudio as decide, type StudioAccessDecision, type StudioAccessQuestion } from './studio-access-rules.js';
import { createMemberTierStore } from './tier-store.js';

export * from './studio-access-rules.js';

/** On this computer an unnamed plan is the one saved here. It is read only when a plan is really asked. */
export const planOnThisComputer = { currentTier: () => createMemberTierStore().currentTier() };

/** On this computer an unnamed company workspace is the one saved here. It is read only when a member is named. */
export const companyWorkspaceOnThisComputer = (): CompanyWorkspaceStore => createCompanyWorkspaceStore();

export function mayUseStudio(access: StudioDeclaration['access'], ask: StudioAccessQuestion = {}, studioId?: string): StudioAccessDecision {
  const asked = ask.studioId ?? studioId;
  const company = ask.memberId !== undefined && ask.companyWorkspace === undefined && asked
    ? { companyWorkspace: companyWorkspaceView(ask.workspaceStore ?? companyWorkspaceOnThisComputer(), ask.memberId, asked), studioId: asked }
    : asked ? { studioId: asked } : {};
  return decide(access, { ...ask, ...company, plan: ask.plan ?? planOnThisComputer });
}
