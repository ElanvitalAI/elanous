// HQ-OPERATOR-DOOR (HQ-MODE-BY-COMPANY-ACCOUNT) — a machine gives the desktop app an owner token only when the device is on its own
// list AND the member server confirms this company's operator. Real: the Tailnet gate over HTTP, the door, the token store.
// Fake: `tailscale whois` and the member server.
import { join } from 'node:path';
import { listTempTokens, matchTempToken, revokeTempTokens } from '../../../auth/temp-tokens.js';
import type { HqOperatorPorts } from '../../../nexus/api/hq-operator-session.js';
import { HQ_OPERATOR_SESSION_PATH, type HqOperatorPolicy } from '../../../nexus/api/tailnet-auth-contract.js';
import { startTailnetAccess } from '../../../nexus/api/tailnet-auth.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HQ = 'https://hq.example.ts.net:8443';
const LOGIN = 'ceo@example.test';
/** Devices of one tailnet: most of them carry the same login. */
const DEVICES: Record<string, object> = {
  '100.64.0.1': { Node: { StableID: 'nLaptopCNTRL', ComputedName: 'laptop' }, UserProfile: { LoginName: LOGIN } },
  '100.64.0.2': { Node: { StableID: 'nRelayCNTRL', ComputedName: 'laptop' }, UserProfile: { LoginName: LOGIN } }, // the laptop's name, another machine
  '100.64.0.3': { Node: { StableID: 'nLaptopCNTRL', ComputedName: 'server', Tags: ['tag:server'] }, UserProfile: { LoginName: LOGIN } },
  '100.64.0.5': { Node: { StableID: 'nTabletCNTRL', ComputedName: 'tablet' }, UserProfile: { LoginName: LOGIN } },
  '100.64.0.4': { Node: { StableID: 'nLaptopCNTRL', ComputedName: 'laptop' }, UserProfile: { LoginName: 'other@example.test' } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-OPERATOR-DOOR',
  title: 'The headquarters opens to a listed device with the company operator\'s one-time ticket, and to nothing else',
  async run(ctx) {
    const failures: string[] = [];
    const tokenDir = join(ctx.universeRoot, 'hq-tokens');
    const ticket = (name: string) => `hqt_${name.replace(/[^A-Za-z0-9]/g, '').padEnd(24, '0')}`;
    const tickets = new Map<string, { company: string; address: string }>();
    const make = (name: string, company = 'acme', address = HQ) => { tickets.set(ticket(name), { company, address }); return ticket(name); };
    let member: 'up' | 'down' | 'busy' = 'up';
    const sent: string[] = [];
    const ports: HqOperatorPorts = {
      tokenDir,
      whois: async (ip) => { if (!DEVICES[ip]) throw new Error('no such peer'); return DEVICES[ip]; },
      fetch: async (url, init) => {
        if (member === 'down') throw new Error('offline');
        if (member === 'busy') return Response.json({ error: 'too-many-requests' }, { status: 429 });
        sent.push(`${url} ${String(init.body)}`);
        const asked = JSON.parse(String(init.body)) as { ticket: string; address: string };
        const row = tickets.get(asked.ticket);
        tickets.delete(asked.ticket); // one use, whatever the answer
        return row && row.address === asked.address ? Response.json({ ok: true, company: row.company, orgId: 'o' }) : Response.json({ error: 'invalid-ticket' }, { status: 403 });
      },
    };
    const operator: HqOperatorPolicy = { member_server: 'https://api.example.test', company: 'acme', address: HQ, devices: ['nLaptopCNTRL'], browsers: ['nTabletCNTRL'] };
    const open = (block: unknown) => startTailnetAccess({
      listen: { host: '127.0.0.1', port: freePort(), passThrough: true }, operator: block as HqOperatorPolicy,
      routes: ['POST', 'DELETE'].map((method) => ({ method, path: HQ_OPERATOR_SESSION_PATH, logins: [LOGIN] })),
    }, async () => new Response('dispatched'), { fetch: async () => new Response('front') }, ports);
    const gate = open(operator);
    const app = { 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.64.0.1', 'x-elanous-desktop': 'hq' };
    const ask = async (body: unknown, headers: Record<string, string> = app, method = 'POST', at = gate) => {
      const response = await fetch(`http://127.0.0.1:${at.port}${HQ_OPERATOR_SESSION_PATH}`, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
      const answer = await response.json() as { token?: string; expiresAt?: string; error?: string };
      ctx.recorder.event('hq-door', { method, status: response.status, error: answer.error ?? '' });
      return { status: response.status, ...answer };
    };
    const refused = async (part: string, error: string, headers: Record<string, string>, body: unknown = { ticket: make(`t${part}`) }) => {
      const got = await ask(body, headers);
      if (got.token || got.error !== error) failures.push(`${part}: ${JSON.stringify({ status: got.status, error: got.error, token: Boolean(got.token) })}`);
    };
    const check = (part: string, ok: boolean, saw: unknown) => { if (!ok) failures.push(`${part}: ${JSON.stringify(saw)}`); };
    try {
      const first = await ask({ ticket: make('good') });
      check('H1 the listed laptop with a ticket gets a token', first.status === 200 && Boolean(first.token && matchTempToken(first.token, { dir: tokenDir })), first.error);
      check('H1 it ends within a working day', Date.parse(first.expiresAt ?? '') - Date.now() <= 12 * 3_600_000, first.expiresAt);
      check('H1 the list names the device', listTempTokens({ dir: tokenDir })[0]?.label === 'hq-desktop.laptop', listTempTokens({ dir: tokenDir }));
      check('H1 the member server is told this machine\'s own address', sent[0]?.includes(HQ) === true, sent);

      await refused('D1 another machine of the same login and name', 'device-not-approved', { ...app, 'x-forwarded-for': '100.64.0.2' });
      await refused('D2 a tagged server', 'device-not-approved', { ...app, 'x-forwarded-for': '100.64.0.3' });
      await refused('D3 the device of someone else', 'device-not-approved', { ...app, 'x-forwarded-for': '100.64.0.4' });
      await refused('D4 an address outside the Tailnet', 'device-not-approved', { ...app, 'x-forwarded-for': '127.0.0.1' });
      await refused('D5 two addresses', 'device-not-approved', { ...app, 'x-forwarded-for': '100.64.0.1, 100.64.0.1' });
      await refused('D6 a device the Tailnet does not know', 'device-not-approved', { ...app, 'x-forwarded-for': '100.64.0.9' });
      await refused('D7 a login without the grant', 'forbidden', { ...app, 'tailscale-user-login': 'other@example.test' });
      check('D8 a refused device never spends or shows its ticket', sent.length === 1, sent.length);

      await refused('W1 a web page', 'not-the-app', { ...app, origin: 'https://evil.example' });
      await refused('W2 a page that hides its origin', 'not-the-app', { ...app, 'sec-fetch-site': 'same-origin' });
      await refused('W3 an unknown program', 'not-the-app', { 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.64.0.1' });

      // A tablet has no app: the headquarters' own page asks there, with the same ticket. The browser writes both headers itself.
      const page = { 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.64.0.5', 'x-elanous-desktop': 'hq-page', origin: HQ, 'sec-fetch-site': 'same-origin' };
      const tablet = await ask({ ticket: make('tablet') }, page);
      check('T1 the listed tablet with a ticket gets a token', tablet.status === 200 && Boolean(tablet.token && matchTempToken(tablet.token, { dir: tokenDir })), tablet.error);
      check('T1 the list says that it was a page', listTempTokens({ dir: tokenDir }).some((row) => row.label === 'hq-desktop.page.tablet'), listTempTokens({ dir: tokenDir }));
      const asked = sent.length;
      await refused('T2 a page of another site on the tablet', 'not-the-app', { ...page, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
      await refused('T3 a page of another machine of the same tailnet', 'not-the-app', { ...page, origin: 'https://other.example.ts.net:8443', 'sec-fetch-site': 'same-site' });
      await refused('T4 a page that says it is the app', 'not-the-app', { ...page, 'x-elanous-desktop': 'hq' });
      await refused('T5 the page on a laptop that is listed for the app only', 'device-not-approved', { ...page, 'x-forwarded-for': '100.64.0.1' });
      await refused('T6 the app on the tablet', 'device-not-approved', { ...app, 'x-forwarded-for': '100.64.0.5' });
      await refused('T7 the page without a grant for its login', 'forbidden', { ...page, 'tailscale-user-login': 'other@example.test' });
      const { origin: _origin, ...unnamed } = page, { 'sec-fetch-site': _site, ...unsaid } = page;
      await refused('T7 a page that does not say where it is from', 'not-the-app', unnamed);
      await refused('T7 a browser that does not say it is the same site', 'not-the-app', unsaid);
      for (const near of [`${HQ}/`, HQ.toUpperCase(), HQ.replace('https', 'http'), HQ.replace(':8443', ''), `${HQ}.evil.example`, 'null'])
        await refused(`T7 almost this address: ${near}`, 'not-the-app', { ...page, origin: near });
      check('T8 none of them spent a ticket', sent.length === asked, sent.length);
      await refused('T9 the page without a ticket', 'no-ticket', page, {});
      const spent = make('spent');
      check('T9 a ticket works once', (await ask({ ticket: spent }, page)).status === 200, 'refused');
      await refused('T9 and never again', 'not-an-operator', page, { ticket: spent });
      check('T9 one command ends every page and no app', revokeTempTokens({ label: 'hq-desktop.page' }, { dir: tokenDir }) === 2 && matchTempToken(first.token!, { dir: tokenDir }) !== null, listTempTokens({ dir: tokenDir }));
      const tabletAgain = await ask({ ticket: make('tabletagain') }, page);
      const left = await ask(null, { ...page, authorization: `Bearer ${tabletAgain.token}` }, 'DELETE');
      check('T10 leaving ends the page\'s token', left.status === 200 && matchTempToken(tabletAgain.token!, { dir: tokenDir }) === null, left.status);

      await refused('C1 no ticket: the login and the device are not enough', 'no-ticket', app, {});
      await refused('C2 a made-up ticket', 'not-an-operator', app, { ticket: ticket('made-up') });
      await refused('C3 the operator of another company', 'not-an-operator', app, { ticket: make('foreign', 'other') });
      await refused('C4 a ticket for another machine', 'not-an-operator', app, { ticket: make('elsewhere', 'acme', 'https://fake.example.ts.net') });
      const once = make('once');
      const used = await ask({ ticket: once });
      check('C5 a ticket works', used.status === 200, used.error);
      await refused('C5 only once', 'not-an-operator', app, { ticket: once });
      member = 'down'; await refused('C6 no answer is a no', 'member-server-unreachable', app);
      member = 'busy'; await refused('C7 too many questions', 'member-server-busy', app);
      member = 'up';

      const gone = await ask(null, { ...app, authorization: `Bearer ${first.token}` }, 'DELETE');
      check('E1 leaving ends the token', gone.status === 200 && matchTempToken(first.token!, { dir: tokenDir }) === null, gone.status);
      check('E1 and no other', matchTempToken(used.token!, { dir: tokenDir }) !== null, 'the second token ended too');
      check('E2 one command ends them all', revokeTempTokens({ label: 'hq-desktop' }, { dir: tokenDir }) === 1 && matchTempToken(used.token!, { dir: tokenDir }) === null, listTempTokens({ dir: tokenDir }));

      for (const [part, block] of [['P1 no operator block', undefined], ['P2 an empty device list', { ...operator, devices: [] }], ['P3 no company', { ...operator, company: '' }],
        ['P4 a member server without https', { ...operator, member_server: 'http://api.example.test' }], ['P5 no address', { ...operator, address: undefined }], ['P6 a page list that is no list', { ...operator, browsers: 'nTabletCNTRL' }]] as const) {
        const shut = open(block);
        try { const got = await ask({ ticket: make('shut') }, app, 'POST', shut); check(part, !got.token && got.error === 'not-set-up', got.error); } finally { shut.stop(true); }
      }
      const older = open({ ...operator, browsers: undefined });
      try { const got = await ask({ ticket: make('older') }, page, 'POST', older); check('P7 without a page list no page comes in', !got.token && got.error === 'device-not-approved', got.error); } finally { older.stop(true); }
    } finally { gate.stop(true); }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];

function freePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}
