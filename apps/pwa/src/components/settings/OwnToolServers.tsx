'use client';

// OWN-TOOL-SERVERS — the person's own tool servers: in Settings and behind the plug button of the chat box.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Plug, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { SettingsCard } from './SettingsCard';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { surfaceForwards } from '@/lib/daemon-config';
import type { DaemonClient } from '@/lib/daemon-client';
import {
  MCP_SERVERS_PATH, type McpServerAdd, type McpServerChange, type McpServerRefusal, type McpServerRefused, type McpServerState, type McpServerView, type McpServersAnswer,
} from '../../../../../src/nexus/api/mcp-servers-contract';

const STATE_WORDS: Readonly<Record<McpServerState, string>> = {
  ready: 'Ready to use', off: 'Switched off', connecting: 'Connecting to the server…', 'wrong-key': 'The key is not right', 'needs-key': 'Needs a key',
  'not-answering': 'Does not answer', 'not-a-tool-server': 'This address is not a tool server', failed: 'Could not be connected',
};
const REFUSAL_WORDS: Readonly<Record<McpServerRefusal, string>> = {
  'name-needed': 'Give it a name.', 'name-taken': 'You already have a tool server with this name.', 'address-needed': 'Enter the address of the server.',
  'address-not-web': 'Only a web address that starts with https:// can be added.',
  'address-carries-secret': 'This address has a key in it. Take the key out of the address and put it into the key field.',
  'https-needed': 'http:// works only on your own network. Use the https:// address.', 'address-not-found': 'This address was not found. Check the spelling.',
  'confirm-private': 'This address is on your computer or your own network. Connect it only if you know this server.',
  'key-invalid': 'This key has characters a key cannot have. Copy it again.', 'not-found': 'This tool server is no longer on the list.',
  'not-editable': 'Set up in the terminal of this computer.', unauthorized: 'Only the owner of this computer can change tool servers.',
  'bad-request': 'That did not work. Try again.', failed: 'That did not work. Try again.',
};

type Answer = { ok: true; answer: McpServersAnswer } | { ok: false; error: McpServerRefusal };
export async function askToolServers(client: Pick<DaemonClient, 'fetchResponse'>, method: string, suffix = '', body?: McpServerAdd | McpServerChange): Promise<Answer> {
  try {
    const response = await client.fetchResponse(`${MCP_SERVERS_PATH}${suffix}`, {
      method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const said = await response.json() as McpServersAnswer | McpServerRefused;
    if (response.ok && 'servers' in said) return { ok: true, answer: said };
    return { ok: false, error: 'error' in said && said.error in REFUSAL_WORDS ? said.error : 'failed' };
  } catch { return { ok: false, error: 'failed' }; }
}

// A phone gets 16 px letters and 44 px targets, a desktop window the sizes of DESIGN.md.
const TEXT = 'text-lg sm:text-sm';
const SMALL = 'text-lg sm:text-xs';
const PRESS = 'min-h-11 text-lg sm:min-h-8 sm:text-[13px]';
const FIELD = 'mt-1 block min-h-11 w-full rounded-lg border border-input bg-card px-2.5 py-1 text-lg font-normal sm:min-h-8 sm:text-sm';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className={cn('block font-medium', TEXT)}>{label}{children}</label>;
}

function ServerRow({ server, busy, act }: { server: McpServerView; busy: boolean; act: (method: string, suffix: string, body?: McpServerChange) => Promise<boolean> }) {
  const t = useWords();
  const [open, setOpen] = useState<'key' | 'remove' | null>(null);
  const [key, setKey] = useState('');
  const at = `/${encodeURIComponent(server.id)}`;
  const keyTrouble = server.state === 'wrong-key' || server.state === 'needs-key';
  const trouble = !['ready', 'off', 'connecting'].includes(server.state);
  return <li data-tool-server={server.id} data-state={server.state} className="space-y-2 py-3">
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className={cn('truncate font-semibold', TEXT)}>{server.name}</p>
        <p className={cn('break-all text-muted-foreground', SMALL)}>{server.address ?? t('Set up in the terminal of this computer.')}</p>
        <p className={cn('mt-1 flex items-center gap-1.5', SMALL, trouble ? 'text-destructive' : 'text-muted-foreground')}>
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', server.state === 'ready' ? 'bg-emerald-600' : trouble ? 'bg-destructive' : 'bg-muted-foreground/50')} />
          {t(STATE_WORDS[server.state])}
        </p>
      </div>
      {server.editable && <label className="-my-2 -mr-2 flex size-11 shrink-0 cursor-pointer items-center justify-center">
        <input type="checkbox" role="switch" checked={server.enabled} disabled={busy} aria-label={t('Use {name}', { name: server.name })} className="size-5"
          onChange={() => void act('PATCH', at, { enabled: !server.enabled })} />
      </label>}
    </div>
    {server.tools.length > 0 && <details className={SMALL}>
      <summary className="cursor-pointer py-2.5 text-muted-foreground sm:py-0.5">{t('{n} tools', { n: server.tools.length })}</summary>
      <p className="break-words">{server.tools.join(', ')}</p>
    </details>}
    {server.editable && <div className="flex flex-wrap gap-2">
      {trouble && !keyTrouble && <Button type="button" variant="outline" className={PRESS} disabled={busy} onClick={() => void act('POST', '/check')}>{t('Try again now')}</Button>}
      {(server.hasKey || keyTrouble) && open !== 'key' && <Button type="button" variant="outline" className={PRESS} disabled={busy} onClick={() => setOpen('key')}>{t('Enter a new key')}</Button>}
      {open !== 'remove' && <Button type="button" variant="ghost" className={PRESS} disabled={busy} onClick={() => setOpen('remove')}>{t('Remove')}</Button>}
    </div>}
    {open === 'key' && <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      void act('PATCH', at, { key }).then((done) => { if (done) { setKey(''); setOpen(null); } });
    }}>
      <Field label={t('Enter a new key')}><input type="password" autoComplete="off" className={FIELD} value={key} onChange={(event) => setKey(event.target.value)} /></Field>
      <div className="flex gap-2">
        <Button type="submit" className={PRESS} disabled={busy || !key.trim()}>{t('Save key')}</Button>
        <Button type="button" variant="ghost" className={PRESS} onClick={() => { setKey(''); setOpen(null); }}>{t('Cancel')}</Button>
      </div>
    </form>}
    {open === 'remove' && <div role="group" className={cn('space-y-2', TEXT)}>
      <p>{t('Remove {name}?', { name: server.name })}{server.hasKey && ` ${t('Its stored key is removed too.')}`}</p>
      <div className="flex gap-2">
        <Button type="button" variant="destructive" className={PRESS} disabled={busy} onClick={() => void act('DELETE', at)}>{t('Yes, remove it')}</Button>
        <Button type="button" variant="ghost" className={PRESS} onClick={() => setOpen(null)}>{t('Cancel')}</Button>
      </div>
    </div>}
  </li>;
}

export function OwnToolServers() {
  const t = useWords();
  const client = useOptionalDaemon()?.client;
  const [answer, setAnswer] = useState<McpServersAnswer | null>(null);
  const [unread, setUnread] = useState<McpServerRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<McpServerRefusal | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', address: '', key: '' });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const act = useCallback(async (method: string, suffix = '', body?: McpServerAdd | McpServerChange): Promise<boolean> => {
    if (!client) return false;
    setBusy(true); setError(null);
    const result = await askToolServers(client, method, suffix, body);
    if (!alive.current) return false;
    setBusy(false);
    if (result.ok) { setAnswer(result.answer); setUnread(null); } else setError(result.error);
    return result.ok;
  }, [client]);
  useEffect(() => {
    if (!client) return;
    let current = true;
    void (async () => {
      const first = await askToolServers(client, 'GET');
      if (!current) return;
      if (!first.ok) { setUnread(first.error); return; }
      setAnswer(first.answer); setUnread(null);
      // The list says what was so at the last connection; ask the servers whether it still is.
      const now = first.answer.servers.some((server) => server.enabled && server.editable) ? await askToolServers(client, 'POST', '/check') : null;
      if (current && now?.ok) setAnswer((shown) => shown === first.answer ? now.answer : shown);
    })();
    return () => { current = false; };
  }, [client]);

  const add = async (confirmPrivate: boolean): Promise<void> => {
    const done = await act('POST', '', { name: form.name, address: form.address, ...(form.key.trim() ? { key: form.key } : {}), ...(confirmPrivate ? { confirmPrivate } : {}) });
    if (done && alive.current) { setForm({ name: '', address: '', key: '' }); setAdding(false); }
  };
  const field = (name: keyof typeof form) => ({
    value: form[name], className: FIELD, disabled: busy,
    onChange: (event: { target: { value: string } }) => { setForm((said) => ({ ...said, [name]: event.target.value })); setError(null); },
  });
  const mayAdd = Boolean(form.name.trim() && form.address.trim());
  return <div data-own-tool-servers className={cn('space-y-3', TEXT)} aria-busy={busy}>
    <p className="text-muted-foreground">{t('Connect a tool server (MCP) by its address. The chat can then use its tools; each tool asks you first.')}</p>
    {unread && <p role="alert" className="text-destructive">{t(unread === 'unauthorized' ? REFUSAL_WORDS.unauthorized : 'Your tool servers could not be read. Check the connection to your computer.')}</p>}
    {!unread && !answer && <p role="status" className="text-muted-foreground">{t('Looking at your tool servers…')}</p>}
    {answer && !answer.available && <p role="status">{t('Tool servers are switched off on this computer. They connect once that is changed in the terminal.')}</p>}
    {answer && answer.servers.length === 0 && !adding && <p className="text-muted-foreground">{t('No tool server yet.')}</p>}
    {answer && answer.servers.length > 0 && <ul className="divide-y divide-border">
      {answer.servers.map((server) => <ServerRow key={server.id} server={server} busy={busy} act={act} />)}
    </ul>}
    {error && error !== 'confirm-private' && <p role="alert" className="text-destructive">{t(REFUSAL_WORDS[error])}</p>}
    {answer && !adding && <Button type="button" className={cn(PRESS, 'max-sm:w-full')} onClick={() => { setAdding(true); setError(null); }}>{t('Add a tool server')}</Button>}
    {answer && adding && <form data-add-tool-server className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); if (mayAdd && !busy) void add(false); }}>
      <Field label={t('What do you call it?')}><input type="text" autoComplete="off" maxLength={60} placeholder={t('e.g. Weather')} {...field('name')} /></Field>
      <Field label={t('Address of the server')}><input type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://example.com/mcp" {...field('address')} /></Field>
      <Field label={t('Key (only if the server needs one)')}><input type="password" autoComplete="off" {...field('key')} /></Field>
      <p className={cn('text-muted-foreground', SMALL)}>{t('The key is kept in the vault of your computer and is not shown again.')}</p>
      {error === 'confirm-private'
        ? <div role="alert" className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
          <p>{t(REFUSAL_WORDS['confirm-private'])}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className={PRESS} disabled={busy} onClick={() => void add(true)}>{t('Yes, connect it')}</Button>
            <Button type="button" variant="ghost" className={PRESS} onClick={() => setError(null)}>{t('Cancel')}</Button>
          </div>
        </div>
        : <div className="flex flex-wrap gap-2">
          <Button type="submit" className={PRESS} disabled={busy || !mayAdd}>{t(busy ? 'Connecting to the server…' : 'Connect this server')}</Button>
          <Button type="button" variant="ghost" className={PRESS} disabled={busy} onClick={() => { setAdding(false); setError(null); setForm({ name: '', address: '', key: '' }); }}>{t('Cancel')}</Button>
        </div>}
    </form>}
  </div>;
}

export function OwnToolServersCard() {
  const t = useWords();
  return <SettingsCard title={t('My tools')} aria-label={t('My tools')}><OwnToolServers /></SettingsCard>;
}

/** The plug button of the chat box. */
export function OwnToolServersButton() {
  const t = useWords();
  const [open, setOpen] = useState(false);
  // A web address that carries only the conversation has no door to the settings of the computer.
  if (!surfaceForwards(MCP_SERVERS_PATH)) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} aria-label={t('My tools')} title={t('My tools')} data-open-own-tools
      className="flex min-h-11 min-w-11 items-center justify-center rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
      <Plug className="h-3.5 w-3.5" aria-hidden />
    </button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="mx-auto max-h-[85dvh] w-full max-w-xl gap-3 overflow-y-auto rounded-t-xl p-4 pb-8">
        <div className="-my-2 -mr-2 flex items-center justify-between">
          <SheetTitle className="text-lg font-semibold">{t('My tools')}</SheetTitle>
          <SheetClose render={<Button variant="ghost" size="icon" className="size-11" aria-label={t('Close')} />}><X aria-hidden /></SheetClose>
        </div>
        <OwnToolServers />
      </SheetContent>
    </Sheet>
  </>;
}
