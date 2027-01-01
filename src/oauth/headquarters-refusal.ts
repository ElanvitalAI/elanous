// HQ-REFUSAL-STAYS-FREE — headquarters would not use its Codex login, since it could not confirm that it is headquarters (oauth/codex.ts).
// The plan is not used up and no account is broken. So nothing may start to pay because of it, no account is marked or tried in its place, and the
// sentence goes to the person as it is. Known by its mark, never by its words. No imports: the terminal's core reads this file too.

/** The mark of the refusal on its way over the brain relay, from headquarters to a body. */
export const HQ_UNCONFIRMED = 'headquarters-unconfirmed';

/** Another subscription may answer after this refusal, a paid brain may not. */
export function refusedByHeadquarters(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === HQ_UNCONFIRMED;
}
