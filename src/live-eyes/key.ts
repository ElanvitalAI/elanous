// LIVE-EYES-KEY-STAYS-HOME — choose the live credential in the daemon, never in a page.
// A person's daemon reads its own OpenAI key from the vault.  HQ is the one deliberate
// exception: it reads the installation key named by the live-eyes policy.  This rule is
// kept separate from boot-vault-keys.ts so a page cannot turn an inherited environment
// variable into a person's live credential.

export type LiveEyesKeyHome = 'person' | 'installation';

export interface LiveEyesKeyPlan {
  readonly name: string;
  readonly home: LiveEyesKeyHome;
}

const atHeadquarters = (): boolean =>
  process.env.ELANOUS_HQ_UNIVERSE === 'hqstate' || process.env.ELANOUS_LIVE_EYES_HEADQUARTERS === '1';

/** The only names live talk may ask the vault for.  The policy names the HQ key; a
 * person's key is deliberately the person's ordinary OpenAI vault entry. */
export function liveEyesKeyPlan(policyKeys: readonly string[], headquarters = atHeadquarters()): LiveEyesKeyPlan {
  if (headquarters) {
    const name = policyKeys[0]?.trim();
    if (!name) throw new Error('live-eyes policy has no installation key name');
    return { name, home: 'installation' };
  }
  const name = policyKeys.find((candidate) => candidate === 'OPENAI_API_KEY')?.trim() || 'OPENAI_API_KEY';
  return { name, home: 'person' };
}

/** A refusal is intentionally a fixed sentence.  In particular, never stringify a
 * provider error: providers sometimes echo the Authorization header in their error. */
export function cleanLiveEyesError(_error: unknown): string {
  return 'The live service refused the connection. Check the OpenAI key in Settings.';
}

export function missingLiveEyesKeyMessage(home: LiveEyesKeyHome): string {
  return home === 'installation'
    ? 'The installation OpenAI key is missing. Add it in Settings.'
    : 'Your own OpenAI key is missing. Add it in Settings.';
}
