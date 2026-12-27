'use client';

import { useContext, useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { useKorean } from '@/lib/screen-words';
import {
  memberSignupBody,
  memberSignupIntentFromSearch,
  ORG_ADMIN_VISIBILITY_NOTICE,
  type MemberSignupLinkIntent,
  type MemberSignupOrgOption,
  type NewsletterChoice,
  type SignupUsageChoice,
} from '@/lib/member-signup-intent';

const KCB_EVENT_CODE = 'KCB1114';
const KCB_START_KEY = 'kcb-qr-journey-started-at';

export default function MemberSignupPage() {
  const t = useWords();
  const daemon = useContext(DaemonContext);
  const korean = useKorean();
  const words = korean ? {
    email: '이메일 주소', code: '여섯 자리 코드', send: '이메일로 코드 받기', verify: '코드 확인',
    sent: '코드를 보낼 수 있다면 이메일로 보냈습니다.', mailFailed: '메일을 보내지 못했습니다. 다시 해 주세요.', company: '회사 코드로 가입하려면 Google로 계속해 주세요.', failed: '요청을 처리하지 못했습니다. 다시 시도해 주세요.',
    restart: '주소를 바꾸거나 코드를 다시 받기', wait: '같은 주소로 다시 받으려면 잠시 기다려 주세요.',
  } : {
    email: 'Email address', code: 'Six-digit code', send: 'Send email code', verify: 'Verify code',
    sent: 'If a code can be sent, it is on its way.', mailFailed: 'We could not send the e-mail. Please try again.', company: 'To join with a company code, continue with Google.', failed: 'The request could not be completed. Please try again.',
    restart: 'Change address or request another code', wait: 'Please wait before requesting another code for the same address.',
  };
  const [intent, setIntent] = useState<MemberSignupLinkIntent | null>(null);
  const [consented, setConsented] = useState(false);
  const [newsletterChoice, setNewsletterChoice] = useState<NewsletterChoice | null>(null);
  const [usageChoice, setUsageChoice] = useState<SignupUsageChoice>('personal');
  const [orgCodeInput, setOrgCodeInput] = useState('');
  const [orgVisibilityConsented, setOrgVisibilityConsented] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [emailError, setEmailError] = useState<'wait' | 'company' | 'failed' | 'mailFailed' | null>(null);
  const [emailAvailable, setEmailAvailable] = useState(false);
  const [email, setEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [emailSent, setEmailSent] = useState(false);
  const [lastEmail, setLastEmail] = useState('');
  const [resendAt, setResendAt] = useState(0);
  const [clock, setClock] = useState(0);
  const emailEndpoint = (path: string) => daemon?.config.baseUrl ? new URL(path, daemon.config.baseUrl).toString() : path;
  useEffect(() => {
    let active = true;
    void fetch(emailEndpoint('/v1/members/email-code/status'), { credentials: 'include' })
      .then(response => response.ok ? response.json() : null)
      .then((result: { available?: unknown } | null) => { if (active) setEmailAvailable(result?.available === true); })
      .catch(() => { if (active) setEmailAvailable(false); });
    return () => { active = false; };
  }, [daemon?.config.baseUrl]);
  useEffect(() => {
    if (!resendAt) return;
    const tick = () => { const at = Date.now(); setClock(at); if (at >= resendAt) clearInterval(timer); };
    const timer = setInterval(tick, 1_000);
    tick();
    return () => clearInterval(timer);
  }, [resendAt]);
  useEffect(() => {
    try {
      const next = memberSignupIntentFromSearch(window.location.search);
      setIntent(next);
      if (next.eventCode === KCB_EVENT_CODE && typeof sessionStorage !== 'undefined') {
        const prior = Number(sessionStorage.getItem(KCB_START_KEY));
        const now = Date.now();
        if (!Number.isFinite(prior) || prior <= 0 || prior > now) sessionStorage.setItem(KCB_START_KEY, String(now));
      }
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The signup link is invalid.'); }
  }, []);

  const hasLinkCode = Boolean(intent?.eventCode || intent?.orgCode);
  const showOrgBanner = Boolean(intent?.orgName || intent?.orgCode);
  const showUsageQuestion = Boolean(intent) && !hasLinkCode;

  const orgOption: MemberSignupOrgOption | undefined = !showUsageQuestion
    ? undefined
    : usageChoice === 'org-code'
      ? { usage: 'org-code', orgCode: orgCodeInput }
      : usageChoice === 'org-request'
        ? { usage: 'org-request', companyName, contactNote }
        : { usage: 'personal' };

  const orgMissing = showUsageQuestion && usageChoice === 'org-code'
    ? [
      ...(orgCodeInput.trim() ? [] : [t('Enter company code')]),
      ...(orgVisibilityConsented ? [] : [t('Agree to administrator visibility')]),
    ]
    : showUsageQuestion && usageChoice === 'org-request'
      ? (companyName.trim() ? [] : [t('Enter company name')])
      : [];

  async function start() {
    if (!intent || !consented || !newsletterChoice || orgMissing.length > 0 || busy) return;
    setBusy(true); setError(''); setEmailError(null);
    try {
      const endpoint = daemon?.config.baseUrl ? new URL('/v1/members', daemon.config.baseUrl).toString() : '/v1/members';
      const response = await fetch(endpoint, { method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(memberSignupBody(intent, newsletterChoice, orgOption)) });
      if (!response.ok) throw new Error(response.status === 400 ? 'Please check your invitation link.'
        : response.status === 429 ? 'Too many requests. Please try again later.' : 'Could not start signup. Please try again.');
      const body = await response.json() as { authorizationUrl?: unknown };
      if (typeof body.authorizationUrl !== 'string' || new URL(body.authorizationUrl).protocol !== 'https:')
        throw new Error('The login address is invalid. Please try again.');
      window.location.assign(body.authorizationUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start signup. Please try again.');
      setBusy(false);
    }
  }
  async function submitEmail() {
    if (!intent || !consented || !newsletterChoice || orgMissing.length || busy) return;
    setBusy(true); setError(''); setEmailError(null);
    try {
      const response = await fetch(emailEndpoint(emailSent ? '/v1/members/email-code/verify' : '/v1/members/email-code/request'), {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(emailSent ? { code: emailCode } : { ...memberSignupBody(intent, newsletterChoice, orgOption), email, locale: korean ? 'ko' : 'en' }),
      });
      if (!response.ok) {
        setEmailError(response.status === 429 ? 'wait' : response.status === 403 ? 'company' : emailSent ? 'failed' : 'mailFailed');
        return;
      }
      if (emailSent) window.location.assign(emailEndpoint('/v1/members/handle'));
      else {
        const result = await response.json() as { retryAfterSeconds?: unknown };
        if (typeof result.retryAfterSeconds !== 'number' || !Number.isFinite(result.retryAfterSeconds) || result.retryAfterSeconds <= 0) throw new Error(words.failed);
        setLastEmail(email.trim().toLowerCase()); setResendAt(Date.now() + result.retryAfterSeconds * 1_000); setEmailSent(true);
      }
    } catch {
      setEmailError(emailSent ? 'failed' : 'mailFailed');
    }
    finally { setBusy(false); }
  }
  // MEMBER-SIGNUP-UX-AUDIT: a disabled button must say what is still missing (QR journey has ~2 minutes).
  const missing = [
    ...(consented ? [] : [t('Agree to the terms')]),
    ...(newsletterChoice ? [] : [t('Choose a newsletter preference')]),
    ...orgMissing,
  ];
  const showMissing = Boolean(intent) && !busy && missing.length > 0;
  return <main className="mx-auto flex w-full max-w-lg flex-col gap-5 px-5 py-12">
    {intent?.eventCode === KCB_EVENT_CODE && <p className="text-sm text-muted-foreground">{t("KCB event experience")}</p>}
    <h1 className="text-3xl font-semibold">{intent?.eventCode === KCB_EVENT_CODE ? t("Start with the QR code and try it now") : t("Sign up for Elanous")}</h1>
    <p>{t("Sign up with Google. If you followed an invitation link, the referral will be recorded when you sign up.")}</p>
    {intent?.ref && <p className="rounded border border-border bg-card p-3 text-sm">{t('The referral link for member ID {id} will be applied.', { id: intent.ref })}</p>}
    {intent?.referralCode && <p className="rounded border border-border bg-card p-3 text-sm">{t("Your existing invitation link will be applied.")}</p>}
    {intent?.eventCode && !showOrgBanner && <p className="rounded border border-border bg-card p-3 text-sm">{t("Invitation code applied")}</p>}
    {showOrgBanner && <div className="space-y-1 rounded border border-border bg-card p-3 text-sm" data-org-signup-banner>
      <p className="font-medium">{intent?.orgName ? t('Signing up for {name}', { name: intent.orgName }) : t("Signing up for a company")}</p>
      <p className="text-muted-foreground">{t(ORG_ADMIN_VISIBILITY_NOTICE)}</p>
    </div>}
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consented} onChange={event => setConsented(event.target.checked)} />
      <span>{t("I agree to the privacy policy and terms of service.")}</span></label>
    <fieldset className="space-y-2 rounded-md border border-border p-4">
      <legend className="px-1 font-medium">{t("Newsletter preference")}</legend>
      <p className="text-sm text-muted-foreground">{t("You can sign up without subscribing. You can review and change your choice after signing in.")}</p>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="newsletterPreference" value="opted_in"
        checked={newsletterChoice === 'opted_in'} onChange={() => setNewsletterChoice('opted_in')} />{t("Subscribe to the newsletter")}</label>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="newsletterPreference" value="declined"
        checked={newsletterChoice === 'declined'} onChange={() => setNewsletterChoice('declined')} />{t("Do not subscribe to the newsletter")}</label>
    </fieldset>
    {showUsageQuestion && <fieldset className="space-y-2 rounded-md border border-border p-4" data-org-usage-step>
      <legend className="px-1 font-medium">{t("How will you use Elanous?")}</legend>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="usageType" value="personal"
        checked={usageChoice === 'personal'} onChange={() => setUsageChoice('personal')} />{t("Personal")}</label>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="usageType" value="org-code"
        checked={usageChoice === 'org-code'} onChange={() => setUsageChoice('org-code')} />{t("Company (with a company code)")}</label>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="usageType" value="org-request"
        checked={usageChoice === 'org-request'} onChange={() => setUsageChoice('org-request')} />{t("Company (no code · request a company workspace)")}</label>
      {usageChoice === 'org-code' && <div className="space-y-2 pt-2">
        <input type="text" name="orgCode" aria-label={t("Enter company code")} placeholder={t("Enter company code")}
          value={orgCodeInput} onChange={event => setOrgCodeInput(event.target.value)}
          className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="orgVisibilityConsent" checked={orgVisibilityConsented}
            onChange={event => setOrgVisibilityConsented(event.target.checked)} />
          <span>{t(ORG_ADMIN_VISIBILITY_NOTICE)}</span>
        </label>
      </div>}
      {usageChoice === 'org-request' && <div className="space-y-2 pt-2">
        <p className="text-sm text-muted-foreground">{t("A company workspace request will be submitted after you complete signup for a personal account.")}</p>
        <input type="text" name="companyName" aria-label={t("Company name")} placeholder={t("Company name")}
          value={companyName} onChange={event => setCompanyName(event.target.value)}
          className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
        <input type="text" name="contactNote" aria-label={t("Contact information or note")} placeholder={t("Contact information or note (optional)")}
          value={contactNote} onChange={event => setContactNote(event.target.value)}
          className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
      </div>}
    </fieldset>}
    <button type="button" disabled={!consented || !newsletterChoice || orgMissing.length > 0 || !intent || busy} onClick={() => void start()}
      aria-describedby={showMissing ? 'signup-missing' : undefined}
      className="rounded-md bg-primary px-4 py-3 text-primary-foreground disabled:opacity-50">
      {busy ? t("Redirecting to Google sign-in…") : t("Sign up with Google and get started")}
    </button>
    {emailAvailable && <div className="space-y-3" data-email-code-signin>
      <label className="block text-sm">{emailSent ? words.code : words.email}
        <input className="mt-1 w-full rounded border border-border bg-background px-3 py-2" type={emailSent ? 'text' : 'email'}
          autoComplete={emailSent ? 'one-time-code' : 'email'} inputMode={emailSent ? 'numeric' : 'email'}
          value={emailSent ? emailCode : email} onChange={event => emailSent ? setEmailCode(event.target.value) : setEmail(event.target.value)} />
      </label>
      {emailSent && <p role="status" className="text-sm">{words.sent}</p>}
      {!emailSent && email.trim().toLowerCase() === lastEmail && clock < resendAt && <p role="status" className="text-sm">{words.wait}</p>}
      <button type="button" disabled={!consented || !newsletterChoice || orgMissing.length > 0 || !intent || busy || !(emailSent ? /^\d{6}$/.test(emailCode) : email.trim()) || (!emailSent && email.trim().toLowerCase() === lastEmail && clock < resendAt)}
        onClick={() => void submitEmail()} className="w-full rounded-md border border-border px-4 py-3 disabled:opacity-50">
        {emailSent ? words.verify : words.send}
      </button>
      {emailSent && <button type="button" onClick={() => { setEmailSent(false); setEmailCode(''); setError(''); setEmailError(null); }} className="text-sm underline">{words.restart}</button>}
    </div>}
    {showMissing && <p id="signup-missing" role="status" className="text-sm text-muted-foreground">
      {t('Before you start, complete: {items}', { items: missing.join(' · ') })}</p>}
    {(emailError || error) && <p role="alert" className="text-sm text-destructive">{emailError ? words[emailError] : t(error)}</p>}
  </main>;
}
