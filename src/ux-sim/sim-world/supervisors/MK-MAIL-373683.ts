// SIM-WORLD supervisors · MK-MAIL-373683 (OP mail#373683 · 무료 회원가입 = 지금 공개).
// The public home is not a file in this repository. The shipped desktop policy and its signup scene are the product
// contract: no signup_not_ready page is held, the member page opens, and its «회원가입» link loads the home form.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseFirstRunPolicy, signupNotReadyMatch } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

interface Fixture {
  mail: number;
  homeCta: string;
  heldPhrase: string;
  signupHref: string;
  signInUrl: string;
}
const fixture = (parse(readFileSync(new URL('../../worlds/packs/supervisors/MK-MAIL-373683.yaml', import.meta.url), 'utf8')) as { fixture: Fixture }).fixture;
const policyText = readFileSync(new URL('../../../../graphs/policies/desktop-first-run.yaml', import.meta.url), 'utf8');
const sceneText = readFileSync(new URL('../../../../apps/desktop/src/first-run-signup-soon.test.ts', import.meta.url), 'utf8');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MK-MAIL-373683',
  title: 'Free membership is open now — the setup sign-up link is not held',
  async run() {
    const policy = parseFirstRunPolicy(parse(policyText) as Record<string, unknown>);
    const signupUrl = new URL(fixture.signupHref, fixture.signInUrl).href;
    const open = policy.member.signInUrl === fixture.signInUrl
      && policy.member.signupNotReady.length === 0
      && !signupNotReadyMatch([] as readonly string[])(signupUrl)
      && policyText.includes(fixture.homeCta)
      && !policyText.includes(fixture.heldPhrase)
      && sceneText.includes(`click('${signupUrl}')`)
      && sceneText.includes("signup-soon')).toBe(false)");
    if (!open) {
      return { ok: false, diff: `mail#${fixture.mail} free signup is still held or its open-link evidence is missing` };
    }
    return { ok: true };
  },
}];
