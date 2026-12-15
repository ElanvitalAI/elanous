import { parseAddress } from '../../els/address.js';
import { pinnedElsSshArgv } from '../../els/attach-ssh.js';
import { federation } from '../../els/federation-client.js';
import { elsHostsPath, loadHostRegistry } from '../../els/hosts.js';
import { popupBrowserInput, popupOwnerRequest } from '../../els/popup-owner-client.js';
import { POPUP_WS } from '../../els/popup-workspace.js';
import { elsHostName, elsSocketPath } from '../../els/protocol.js';
import { loadRemoteLsPolicy } from '../../els/remote-ls-policy.js';
import type { ElsResult } from '../../els/core.js';

async function remoteInput(argv: string[], payload: object): Promise<ElsResult> {
  const signal = AbortSignal.timeout(loadRemoteLsPolicy().timeoutMs);
  const child = Bun.spawn(['ssh', ...argv, 'elanous', 'side', 'term', 'owner-stdio'], {
    stdin: new Blob([JSON.stringify(payload)]), stdout: 'pipe', stderr: 'ignore', signal,
  });
  const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error('Remote terminal did not respond.');
  const result = JSON.parse(output) as ElsResult;
  if (![0, 1, 2].includes(result.exitCode) || typeof result.message !== 'string')
    throw new Error('Invalid remote terminal response.');
  return result;
}

export async function handleElsPopupTerminal(
  req: Request,
  stateRoot: string,
  requestLocal: typeof popupOwnerRequest = popupOwnerRequest,
): Promise<Response> {
  const registry = loadHostRegistry(elsHostsPath(stateRoot));
  const localHost = elsHostName();
  const hosts = registry.hosts.filter(host => host.kind !== 'herdr');
  const fed = federation(registry, stateRoot);
  if (req.method === 'GET') {
    const listed = await fed.list();
    if (listed.exitCode !== 0) return Response.json({ error: 'Terminal list is unavailable.' }, { status: 503 });
    const rows = (JSON.parse(listed.message) as { panes: Record<string, unknown>[] }).panes;
    return Response.json({ panes: rows.filter(row => row.workspace === POPUP_WS && row.state !== 'exited').map(row => ({
      address: row.address, host: row.host, title: row.title, inputHolder: row.inputHolder,
      canType: row.host === localHost || hosts.some(host => host.name === row.host && host.update),
    })) });
  }
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405 });
  let value: unknown;
  try { value = await req.json(); }
  catch { return Response.json({ error: 'Invalid popup terminal input.' }, { status: 400 }); }
  const input = popupBrowserInput(value);
  const address = input && parseAddress(input.pane);
  if (!input || !address?.host) return Response.json({ error: 'Invalid popup terminal input.' }, { status: 400 });
  const pane = `${address.ws}/${address.tab}/${address.pane}`;
  try {
    const host = hosts.find(row => row.name === address.host);
    const result = address.host === localHost
      ? await requestLocal(elsSocketPath(stateRoot), { ...input, pane })
      : host?.update
        ? await remoteInput(pinnedElsSshArgv({ ...host, attach: host.update }), { ...value as object, pane })
        : { exitCode: 1, message: 'Direct typing is unavailable on this host.' };
    return Response.json(result.exitCode === 0 ? { ok: true } : { error: result.message }, {
      status: result.exitCode === 0 ? 200 : result.exitCode === 2 ? 400 : 409,
    });
  } catch {
    return Response.json({ error: 'Could not reach the popup terminal. Check its input before retrying.' }, { status: 503 });
  }
}
