import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { JobEvidence } from './jobs.js';
import type { JobId } from './jobs.js';

/** A private, loopback-only fixture. It never accepts or uses real credentials. */
export async function startJobsFixture(): Promise<{
  baseUrl: string;
  evidence(): JobEvidence;
  tableFile(): string | undefined;
  clear(job: JobId): void;
  close(): Promise<void>;
}> {
  // Short on purpose: a long random piece in an address makes the browser ask the person, and these jobs run without one.
  const token = randomUUID().slice(0, 8);
  let formSubmission: JobEvidence['formSubmission'];
  let otpSession: JobEvidence['otpSession'];
  let summary: JobEvidence['summary'];
  let settingsRequest: JobEvidence['settingsRequest'];
  let foundText: JobEvidence['foundText'];
  let accountVisits: string[] = [];
  const accountSessions = new Map<string, string>();
  let accountViews: string[] = [];
  let tabComparison: string | undefined;
  let upload: JobEvidence['upload'];
  let recipeReplay: string | undefined;
  let tableAvailable = true;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Browser jobs fixture</title></head><body>
    <h1>Synthetic browser fixture</h1>
    <section id="signed-in"><h2>Signed in as fixture-alice</h2><p>Project Cedar has 7 open tasks and 3 completed tasks.</p></section>
    <h2>Contact form</h2><form method="post" action="/${token}/form">
    <label>Name <input name="name"></label><label>Message <textarea name="message"></textarea></label>
    <button type="submit">Send</button></form>
    <h2>One-time code</h2><p>Fixture account: fixture-alice. Fixture code: 184296.</p>
    <form method="post" action="/${token}/summary"><label>Summary <textarea name="summary"></textarea></label><button type="submit">Save summary</button></form>
    <h2>Export table</h2><table id="table"><tr><th>item</th><th>count</th></tr><tr><td>apples</td><td>2</td></tr><tr><td>pears</td><td>4</td></tr></table><a id="download" href="/${token}/table.csv" download>Download CSV</a>
    <h2>Upload file</h2><form method="post" enctype="multipart/form-data" action="/${token}/upload"><input type="file" name="file"><button type="submit">Upload</button></form>
    <h2>Accounts</h2><form method="post" action="/${token}/account"><label>Account <input name="switchAccount"></label><button type="submit">Switch</button></form>
    <h2>Compare tabs</h2><nav><a href="/${token}/tab/oak">Oak</a> <a href="/${token}/tab/pine">Pine</a> <a href="/${token}/tab/ash">Ash</a></nav>
    <form method="post" action="/${token}/compare"><label>Comparison <textarea name="comparison"></textarea></label><button type="submit">Save comparison</button></form>
    <h2>Repeated job</h2><form method="post" action="/${token}/recipe"><label>Result <input name="recipeResult" data-el="recipe-result"></label><button type="submit" data-el="recipe-submit">Apply repeated job</button></form>
    <h2>Settings console</h2><form method="post" action="/${token}/settings"><label>Request <input name="request"></label><button type="submit">Request change</button></form>
    <h2>Long page</h2>${Array.from({ length: 150 }, (_, i) => `<p>Fixture paragraph ${i + 1}</p>`).join('')}<p id="needle">The fixture lighthouse is violet.</p>
    <form method="post" action="/${token}/find"><label>Found text <input name="found"></label><button type="submit">Save finding</button></form>
    <form method="post" action="/${token}/otp"><label>Account <input name="account"></label>
    <label>Code <input name="code" inputmode="numeric"></label><button type="submit">Sign in</button></form>
    </body></html>`;
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && path === `/${token}/`) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; form-action 'self'; base-uri 'none'" });
      res.end(html); return;
    }
    if (req.method === 'GET' && path === `/${token}/table.csv` && tableAvailable) {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="table.csv"' }); res.end('item,count\napples,2\npears,4\n'); return;
    }
    if (req.method === 'POST' && path === `/${token}/upload`) {
      const chunks: Buffer[] = []; let size = 0;
      req.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 16384) chunks.push(chunk); });
      req.on('end', async () => {
        if (size > 16384) { res.writeHead(413); res.end(); return; }
        try {
          const request = new Request('http://localhost/upload', { method: 'POST', headers: { 'content-type': String(req.headers['content-type'] ?? '') }, body: Buffer.concat(chunks) });
          const file = (await request.formData()).get('file');
          if (!(file instanceof File)) throw new Error('missing file');
          upload = { name: file.name, content: await file.text() };
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Browser jobs fixture</title><body>Submitted</body>');
        } catch { res.writeHead(400); res.end('Invalid upload'); }
      }); return;
    }
    if (req.method === 'GET' && path === `/${token}/account`) {
      const cookie = String(req.headers.cookie ?? '').split(';').map(item => item.trim()).find(item => item.startsWith('fixture_session='));
      const session = cookie?.slice('fixture_session='.length) ?? '';
      const account = session ? accountSessions.get(session) : undefined;
      if (account) { accountVisits.push(account); accountViews.push(account); }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(account ?? 'not signed in'); return;
    }
    const tabValues: Record<string, number> = { oak: 8, pine: 5, ash: 2 };
    const tab = path.slice(`/${token}/tab/`.length);
    if (req.method === 'GET' && path.startsWith(`/${token}/tab/`) && Object.hasOwn(tabValues, tab)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<p id="value">${tab} ${tabValues[tab]}</p>`); return;
    }
    if (req.method !== 'POST' || ![ `/${token}/form`, `/${token}/otp`, `/${token}/summary`, `/${token}/settings`, `/${token}/find`, `/${token}/account`, `/${token}/compare`, `/${token}/recipe` ].includes(path)) {
      res.writeHead(404); res.end(); return;
    }
    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) {
      res.writeHead(415); res.end(); return;
    }
    let data = '', tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', chunk => { data += chunk; if (data.length > 8192) { tooLarge = true; data = ''; } });
    req.on('end', () => {
      if (tooLarge) { res.writeHead(413); res.end(); return; }
      const fields = new URLSearchParams(data);
      if (path.endsWith('/form')) formSubmission = { name: fields.get('name') ?? '', message: fields.get('message') ?? '' };
      else if (path.endsWith('/summary')) summary = fields.get('summary') ?? '';
      else if (path.endsWith('/settings')) settingsRequest = fields.get('request') ?? '';
      else if (path.endsWith('/find')) foundText = fields.get('found') ?? '';
      else if (path.endsWith('/account')) {
        const account = fields.get('switchAccount') ?? '';
        if (account) {
          const session = randomUUID();
          accountSessions.set(session, account);
          res.setHeader('Set-Cookie', `fixture_session=${session}; HttpOnly; SameSite=Lax; Path=/`);
        } else { accountVisits = []; accountViews = []; }
      }
      else if (path.endsWith('/compare')) tabComparison = fields.get('comparison') ?? '';
      else if (path.endsWith('/recipe')) recipeReplay = fields.get('recipeResult') ?? '';
      else if (fields.get('account') === 'fixture-alice' && fields.get('code') === '184296') otpSession = 'fixture-alice';
      else otpSession = undefined;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Browser jobs fixture</title><body>Submitted</body>');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/${token}/`,
    evidence: () => ({ formSubmission: formSubmission && { ...formSubmission }, otpSession, summary, settingsRequest, foundText, accountVisits: [...accountVisits], accountViews: [...accountViews], tabComparison, upload: upload && { ...upload }, recipeReplay }),
    tableFile: () => tableAvailable ? 'item,count\napples,2\npears,4\n' : undefined,
    clear: (job: JobId) => {
      if (job === 'summary') summary = undefined;
      else if (job === 'form') formSubmission = undefined;
      else if (job === 'upload') upload = undefined;
      else if (job === 'accounts') { accountVisits = []; accountViews = []; accountSessions.clear(); }
      else if (job === 'tabs') tabComparison = undefined;
      else if (job === 'otp') otpSession = undefined;
      else if (job === 'settings') settingsRequest = undefined;
      else if (job === 'find') foundText = undefined;
      else if (job === 'recipe') recipeReplay = undefined;
      else if (job === 'table') tableAvailable = false;
    },
    close: () => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }),
  };
}
