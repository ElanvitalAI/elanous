export interface MemberSignupLinkIntent {
  ref?: string;
  referralCode?: string;
  eventCode?: string;
  orgCode?: string;
  orgName?: string;
}
export type NewsletterChoice = 'opted_in' | 'declined';
export type SignupUsageChoice = 'personal' | 'org-code' | 'org-request';
export interface OrgSignupRequestInput {
  companyName: string;
  contactNote?: string;
}
export type MemberSignupOrgOption =
  | { usage: 'personal' }
  | { usage: 'org-code'; orgCode: string }
  | { usage: 'org-request'; companyName: string; contactNote?: string };

export const NEWSLETTER_REVISION = 'newsletter-v1';
export const ORG_ADMIN_VISIBILITY_NOTICE = 'This company’s administrators can see your name and email.';

/** Public member ID and legacy referral code are distinct, mutually exclusive inputs. */
export function memberSignupIntentFromSearch(search: string): MemberSignupLinkIntent {
  const params = new URLSearchParams(search);
  const refs = params.getAll('ref');
  const referralCodes = params.getAll('referralCode');
  const eventCodes = params.getAll('code');
  const linkEventCodes = params.getAll('eventCode');
  const orgCodes = params.getAll('orgCode');
  const orgNames = params.getAll('orgName');
  if (refs.length > 1 || referralCodes.length > 1 || eventCodes.length > 1 || linkEventCodes.length > 1
    || orgCodes.length > 1 || orgNames.length > 1 || (refs.length && referralCodes.length))
    throw new Error('The signup link contains duplicate referral information.');
  const ref = refs[0]?.trim();
  const referralCode = referralCodes[0]?.trim();
  // UX #116886 · JUD #116120: the invite code is the first non-empty value after trimming across
  // code= and eventCode= — the same rule the hosted login's inviteCodeFrom applies, so the PWA
  // notice line, the PWA POST, and the hosted login cannot disagree (mixed: code= wins; an
  // empty or whitespace-only code= falls through to eventCode= instead of dead-ending).
  const rawEventCode = [eventCodes[0], linkEventCodes[0]]
    .map((value) => (value ?? '').trim().toUpperCase())
    .find(Boolean);
  // The demo code accepts common spoken and printed separators; other event codes keep their spelling.
  const eventCode = rawEventCode?.replace(/[_\-\s]/g, '') === 'KCB1114' ? 'KCB1114' : rawEventCode;
  const orgCode = orgCodes[0]?.trim().toUpperCase();
  const orgName = orgNames[0]?.trim();
  if (referralCodes.length && !referralCode) throw new Error('The invitation code is empty.');
  if (refs.length && !ref) throw new Error('The member ID is empty.');
  if ((eventCodes.length || linkEventCodes.length) && !eventCode) throw new Error('The event code is empty.');
  if (orgCodes.length && !orgCode) throw new Error('The company code is empty.');
  if (referralCode && !/^[A-Za-z0-9_-]{1,80}$/.test(referralCode)) throw new Error('The invitation code is invalid.');
  if (ref && !(/^em_[A-Za-z0-9_-]{3,80}$/.test(ref) || /^[a-z][a-z0-9_]{2,29}$/.test(ref)))
    throw new Error('The member ID is invalid.');
  if (eventCode && !/^[A-Z0-9_-]{1,80}$/.test(eventCode)) throw new Error('The event code is invalid.');
  if (orgCode && !/^[A-Z0-9_-]{3,80}$/.test(orgCode)) throw new Error('The company code is invalid.');
  if (orgName && orgName.length > 120) throw new Error('The company name is invalid.');
  return {
    ...(ref ? { ref } : {}),
    ...(referralCode ? { referralCode } : {}),
    ...(eventCode ? { eventCode } : {}),
    ...(orgCode ? { orgCode } : {}),
    ...(orgName ? { orgName } : {}),
  };
}

export function memberSignupBody(
  intent: MemberSignupLinkIntent,
  newsletterChoice?: NewsletterChoice,
  orgOption?: MemberSignupOrgOption,
) {
  const { ref, orgName: _orgName, ...rest } = intent;
  const orgFields = orgOption?.usage === 'org-code' && orgOption.orgCode.trim()
    ? { orgCode: orgOption.orgCode.trim().toUpperCase() }
    : orgOption?.usage === 'org-request' && orgOption.companyName.trim()
      ? {
        orgSignupRequest: {
          companyName: orgOption.companyName.trim(),
          ...(orgOption.contactNote?.trim() ? { contactNote: orgOption.contactNote.trim() } : {}),
        },
      }
      : {};
  return {
    consents: { privacy: 'privacy-v1', terms: 'terms-v1' },
    ...(ref ? ref.startsWith('em_') ? { legacyPublicId: ref } : { referrerMemberId: ref } : {}),
    ...rest,
    ...orgFields,
    ...(newsletterChoice ? { newsletterPreference: { choice: newsletterChoice, revision: NEWSLETTER_REVISION } } : {}),
  };
}
