'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { DaemonClient } from '../../lib/daemon-client';
import type { SpaceEntry } from '../../lib/space-home';
import { confirmCompanyJoin, writeCompanyJoin, type CompanyJoinReceipt } from '../../lib/company-space-join';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';

const messages = {
  empty: 'Enter your company code.',
  invalid: 'This company code is invalid or no longer available.',
  'connection-required': 'Run elanous member connect in the desktop terminal to connect your account, then try again.',
  failed: 'Could not join the company space. Try again.',
  'cannot-confirm': 'Cannot confirm your company space or role. Try checking again.',
};

export function CompanySpaceJoinForm({ client, onConfirmed }: {
  client: Pick<DaemonClient, 'fetchResponse'>;
  onConfirmed: (space: SpaceEntry) => void;
}) {
  const t = useWords();
  const code = useRef<HTMLInputElement>(null);
  const consent = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<keyof typeof messages | null>(null);
  const [receipt, setReceipt] = useState<CompanyJoinReceipt | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || (!receipt && !consent.current?.checked)) return;
    busy.current = true;
    setPending(true);
    setMessage(null);
    try {
      let next = receipt;
      if (!next) {
        const result = await writeCompanyJoin(client, code.current?.value ?? '');
        if (result.status !== 'joined') {
          setMessage(result.status);
          return;
        }
        next = result.receipt;
        setReceipt(next);
        if (code.current) code.current.value = '';
      }
      const confirmed = await confirmCompanyJoin(client, next);
      if (!confirmed) {
        setMessage('cannot-confirm');
        return;
      }
      setReceipt(null);
      if (consent.current) consent.current.checked = false;
      onConfirmed(confirmed);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <form aria-label={t('Join a company space')} onSubmit={submit} className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm">
      <h2 className="font-semibold">{t('Join a company space')}</h2>
      {receipt ? null : (
        <fieldset disabled={pending} className="space-y-3">
          <label className="block space-y-1 text-xs">
            <span className="font-medium">{t('Company code')}</span>
            <input ref={code} name="company-code" autoComplete="off" spellCheck={false}
              className="block h-8 w-full max-w-sm rounded-lg border border-input bg-transparent px-2.5 text-sm" />
          </label>
          <label className="flex items-start gap-2">
            <input ref={consent} name="company-consent" type="checkbox" required className="mt-1" />
            {t('Company admins can see my name and email.')}
          </label>
        </fieldset>
      )}
      <Button type="submit" variant="outline" disabled={pending}>
        {receipt ? t('Check membership') : t('Join company space')}
      </Button>
      {pending && <p role="status">{t('Checking company membership…')}</p>}
      {message && <p role="status">{t(messages[message])}</p>}
    </form>
  );
}
