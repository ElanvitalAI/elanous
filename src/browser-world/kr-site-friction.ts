import pack from '../../graphs/policies/browser-kr-site-friction.yaml';
import type { WorldOutcome } from './bridge.js';
import type { PageContext } from './policy.js';
import { StepLedger, stepCardView, type StepSurface } from './receipts.js';

/** The explicit browser world verb is the reporting boundary, not an authentication driver.
 * Observe: one coded step receipt; judge: the policy's named forms; recover: manual card.
 * Page text, selectors, secrets and URL query/fragment are never copied into the report.
 */
export function reportKrSiteFriction(ledger: StepLedger, surface: StepSurface, ctx: PageContext): WorldOutcome {
  const forms = pack.forms as Record<string, string>;
  const form = (ctx.input ?? '').trim();
  let url = '';
  try {
    const parsed = new URL(ctx.url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw Error('Invalid page');
    url = parsed.origin + parsed.pathname;
  } catch { /* Reject before any card can refer to an unsafe location. */ }
  const validForm = Object.hasOwn(forms, form) && typeof forms[form] === 'string' && !!forms[form].trim();
  const code = !url ? 'kr-site-invalid-location' : !validForm ? 'kr-site-unknown-form' : `kr-site-${form}`;
  const text = !url ? 'Open an HTTP or HTTPS page without embedded credentials before reporting friction.'
    : !validForm ? `Enter one obstacle: ${Object.keys(forms).join(', ')}.` : forms[form]!;
  const title = 'Korean site friction';
  const card = url && validForm ? ledger.raiseCard({
    surface, verb: 'kr-site-handoff', question: 'Continue this step yourself in your browser?',
    detail: text, url, title, ctx: { url, title }, manualBrowserAction: true, browserTarget: 'person-browser',
  }) : undefined;
  const receipt = ledger.record({
    surface, kind: 'decide', action: 'kr-site-handoff', url, title, input: '',
    status: card ? 'waiting' : 'refused', result: text, code, ms: 0, ...(card ? { card: card.id } : {}),
  });
  if (card) return { status: 'waiting', text, card, view: stepCardView(card), receipt };
  return { status: 'refused', text, receipt };
}
