// Three generic office pages and the desktop browser that shows them, kept in this process. The browser answers the same
// tool names as the app; `press` is the person's own hand and is not a tool.
import { OFFICE_FORMS, type OfficeForm } from '../../../browser-shared/office-webapp-pack.js';

/** renamed: the first field lost its saved place and only has its form name. gone: it is not on the page at all. */
export type OfficeLayout = 'normal' | 'renamed' | 'gone';
export const officeUrl = (form: OfficeForm) => `https://${form}.office.test/form`;

/** unseen: the browser did not notice that it shows a sign-in page. */
export function officeBrowser(options: { layouts?: Partial<Record<OfficeForm, OfficeLayout>>; signedOut?: OfficeForm; unseen?: true; lostAfter?: number } = {}) {
  const sent: Record<OfficeForm, Record<string, string>[]> = { approval: [], board: [], attendance: [] };
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let form: OfficeForm | null = null;
  let typed: Record<string, string> = {};
  let signedOut = options.signedOut;
  let handedOff = '';
  const url = () => (form === null ? null : form === signedOut ? 'https://sso.office.test/login' : officeUrl(form));

  const fieldAt = (selector: unknown) => OFFICE_FORMS[form!].find((key, i) => {
    const layout = i === 0 ? options.layouts?.[form!] ?? 'normal' : 'normal';
    return (layout === 'normal' && selector === `[data-el="${key}"]`) || (layout !== 'gone' && selector === `[name="${key}"]`);
  });

  return {
    sent, calls,
    get handedOff() { return handedOff; },
    typed: () => ({ ...typed }),
    async runTool(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      calls.push({ tool, args });
      if (tool === 'desktop_browser_import_session') return { ok: true, imported: 0 };
      if (tool === 'desktop_browser_open') {
        form = (Object.keys(OFFICE_FORMS) as OfficeForm[]).find(name => officeUrl(name) === String(args.url).split('?')[0]) ?? null;
        typed = {}; handedOff = '';
        return { ok: true, url: url(), ...(form === signedOut && !options.unseen ? { signIn: { host: 'sso.office.test' } } : {}) };
      }
      if (handedOff) return { ok: false, code: 'handed-off' };
      if (tool === 'desktop_browser_handoff') { handedOff = String(args.prompt); return { ok: true, handoff: { mode: 'handed-off', prompt: handedOff } }; }
      if (tool === 'desktop_browser_type') {
        if (options.lostAfter !== undefined && Object.keys(typed).length >= options.lostAfter) return { ok: false, code: 'refused' };
        const field = fieldAt(args.selector);
        if (!field) return { ok: false, code: 'not-found' };
        typed[field] = String(args.text);
        return { ok: true, into: args.selector, url: url() };
      }
      return { ok: false, code: 'missing-feature' };
    },
    /** The person signs in themselves, or sends the form they see. */
    signIn() { signedOut = undefined; },
    press() { sent[form!].push({ ...typed }); },
  };
}
