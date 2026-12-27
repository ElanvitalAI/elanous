// STUDIO-ACCESS-ONE-QUESTION — who may open a studio or one of its features. The app, the chat, a weave and the command line all
// ask here (내부 문서 `STUDIOS` §5).
//   Two different things close a studio. A PLAN is about money: it is asked only while paid plans are open (studio-access.yaml).
//   COMPANY and HIDDEN are about who the studio is for: they hold with or without paid plans.
// The plan comes from a file on this computer, which a person can edit: before anything is sold the server has to sign it. Money
// we pay for (class codes, gift codes, the member server) is limited where it is spent, not here.
// No server import may enter this file: the web page asks the same question (scripts/ratchets/web-page-imports.test.ts).
import type { StudioDeclaration } from '../plugins/core/studio.js';
import { paidPlansOpen } from './paid-plans.js';
import type { MemberTierStore } from './tier-store.js';

export const STUDIO_PLANS = ['free', 'pro', 'advanced'] as const;
const rank = (plan: string | null | undefined): number => (STUDIO_PLANS as readonly (string | null | undefined)[]).indexOf(plan);

export interface StudioAccessDecision { readonly allowed: boolean; readonly reason: string }
export interface StudioAccessQuestion {
  readonly feature?: string;
  /** Facts about the person, from the server. Absent = not known = no. */
  readonly company?: boolean;
  readonly invited?: boolean;
  readonly plan?: Pick<MemberTierStore, 'currentTier'>;
  readonly paidOpen?: boolean;
}

export function mayUseStudio(access: StudioDeclaration['access'], ask: StudioAccessQuestion = {}): StudioAccessDecision {
  if (access.mode === 'company' && ask.company !== true) return { allowed: false, reason: 'This studio opens in a company workspace.' };
  if (access.mode === 'hidden' && ask.invited !== true) return { allowed: false, reason: 'This studio is not open yet.' };
  if (!(ask.paidOpen ?? paidPlansOpen())) return { allowed: true, reason: 'Open to everyone.' };

  // The lowest plan the studio names opens it; a feature can ask for a higher one, never for less than its studio.
  const studio = access.mode === 'paid' ? Math.min(...(access.plans ?? ['pro']).map(rank)) : 0;
  const declared = ask.feature === undefined || access.mode === 'free' ? undefined
    : Object.hasOwn(access.features ?? {}, ask.feature) ? access.features![ask.feature] : undefined;
  const feature = declared === undefined ? 0 : rank(declared);
  // A word that is not a plan is refused when the declaration is read. Here it can only close, never open.
  if (studio < 0 || feature < 0) return { allowed: false, reason: 'The plan this needs is not known.' };
  const need = Math.max(studio, feature);
  if (need === 0) return { allowed: true, reason: 'In the free part.' };

  let mine: string | null = null;
  try { mine = ask.plan?.currentTier() ?? null; } catch { /* unreadable = not known */ }
  if (rank(mine) >= need) return { allowed: true, reason: 'In your plan.' };
  return { allowed: false, reason: `This needs the ${STUDIO_PLANS[need]} plan.${rank(mine) < 0 ? ' Your plan could not be read, so only the free part is open.' : ''}` };
}
