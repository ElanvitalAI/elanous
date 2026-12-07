import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import type { MissionWorkbenchListing } from '../../../els/mission-workbench.js';
import { elsSocketPath, type ElsRequest } from '../../../els/protocol.js';
import { createLineDecoder } from '../../../els/wire.js';
import { approvalCardDir, FileApprovalCardStore } from '../../../hitl/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { MISSION_WORKBENCH_PATH } from '../../../nexus/api/rest-route-paths.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MISSION-WORKBENCH',
  title: 'Mission progress, terminal output, approvals and artifacts through the owner route',
  async run(ctx) {
    // SimKit's nested TMPDIR can exceed macOS's Unix socket path limit.
    const priorTmp = process.env.TMPDIR;
    if (process.platform === 'darwin' && priorTmp?.includes('/simkit/')) process.env.TMPDIR = priorTmp.split('/simkit/')[0];
    let socketDir: ReturnType<typeof shortSocketDir>;
    try { socketDir = shortSocketDir(ctx.universeRoot, 'mission'); }
    finally { if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp; }
    const root = socketDir.dir;
    const socketPath = elsSocketPath(root);
    const pane = 'work/tab/shell';
    const screen = 'Export complete';
    const mission = {
      goal: 'Build the report', steps: [{ title: 'Export', status: 'doing' as const }],
      startedAt: 42, current: { index: 1, title: 'Export' }, total: 1, done: 0,
      commands: 1, folder: root, recording: 'idle' as const,
    };
    let listing: MissionWorkbenchListing;
    const socket = createServer(client => {
      const decoder = createLineDecoder(line => {
        const request = JSON.parse(line) as ElsRequest;
        const message = request.op === 'auth' ? 'auth: ok'
          : request.op === 'ls' ? JSON.stringify(listing)
          : request.op === 'read' && request.pane === pane && request.ansi ? screen : undefined;
        client.write(JSON.stringify({ exitCode: message === undefined ? 1 : 0, message: message ?? 'Unexpected request' }) + '\n');
      });
      client.on('data', data => decoder.push(data));
    });
    const priorRoot = getElanousConfigDirOverride();
    const priorSource = getElanousConfigDirOverrideSource();
    try {
      mkdirSync(dirname(socketPath), { recursive: true });
      await new Promise<void>((resolve, reject) => socket.once('error', reject).listen(socketPath, resolve));
      setElanousConfigDir(root);
      const cards = new FileApprovalCardStore(approvalCardDir(root));
      const card = cards.open({ title: 'Approve export', kind: 'bash', ttlMs: 60_000 });
      listing = { sideMissions: { [pane]: mission }, sideAsks: [
        { id: card.approvalId, title: card.title, shell: pane }, { id: 'other-card', title: 'Other approval', shell: 'other-pane' },
      ] };
      const bearerToken = 'sim-mission-owner';
      const options = { metaApi: { bearerToken, noAuth: false } } as NexusHttpServerOpts;
      const proxy = createDevProxyRuntimeRef();
      const call = async (method = 'GET', query = '', body?: object, owner = true) => {
        const headers = new Headers({ origin: 'https://pwa.example.test', 'content-type': 'application/json' });
        if (owner) headers.set('authorization', `Bearer ${bearerToken}`);
        const response = await routeRequest(new Request(`http://nexus.sim${MISSION_WORKBENCH_PATH}${query}`, {
          method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
        }), options, {} as never, null, proxy);
        if (!response) throw new Error('Mission workbench route did not answer');
        return response;
      };
      const doneWhen: Record<string, boolean> = {};
      const allowsOrigin = (response: Response) => response.headers.get('access-control-allow-origin') === '*';
      const preflight = await call('OPTIONS', '', undefined, false);
      doneWhen.preflight = preflight.status === 204 && allowsOrigin(preflight)
        && ['GET', 'POST'].every(method => preflight.headers.get('access-control-allow-methods')?.includes(method))
        && preflight.headers.get('access-control-allow-headers')?.includes('authorization') === true;
      doneWhen.ownerOnly = (await call('GET', '', undefined, false)).status === 401;
      const list = await call();
      const row = (await list.json()).missions?.[0];
      doneWhen.progress = allowsOrigin(list) && row?.pane === pane && row?.currentStep === 1
        && row?.steps[0]?.title === 'Export' && row?.approvals.length === 1 && row.approvals[0].id === card.approvalId;
      const query = '?' + new URLSearchParams({ pane, startedAt: String(mission.startedAt) });
      const terminal = await call('GET', query);
      doneWhen.terminal = allowsOrigin(terminal) && (await terminal.json()).screen === screen;
      const answer = { pane, approvalId: card.approvalId, approved: true };
      const wrongPane = await call('POST', '', { ...answer, pane: 'other-pane' });
      const approved = await call('POST', '', answer);
      const replay = await call('POST', '', { ...answer, approved: false });
      doneWhen.approval = wrongPane.status === 409 && approved.status === 200 && allowsOrigin(approved)
        && replay.status === 409 && cards.answerOf(card.approvalId)?.approved === true;
      const artifact = join(root, 'artifacts', 'side-shell', 'report.md');
      mkdirSync(dirname(artifact), { recursive: true });
      writeFileSync(artifact, '# Report');
      listing = { completedSideMissions: { [pane]: {
        ...mission, recording: 'saved', recordingStartedAt: 43, recordingEndedAt: 60, endedAt: 61, artifacts: ['report.md'],
      } } };
      const completed = (await (await call()).json()).missions?.[0];
      doneWhen.completed = completed?.pane === pane && completed?.startedAt === 42 && completed?.endedAt === 61
        && completed?.recordingStartedAt === 43 && completed?.recordingEndedAt === 60 && completed?.approvals.length === 0;
      const download = await call('GET', query + '&artifact=report.md');
      const stale = await call('GET', '?pane=' + encodeURIComponent(pane) + '&startedAt=0&artifact=report.md');
      doneWhen.artifact = download.status === 200 && allowsOrigin(download)
        && await download.text() === '# Report' && stale.status === 404;
      ctx.recorder.event('desktop.mission-workbench.done-when', doneWhen);
      const failed = Object.keys(doneWhen).filter(check => !doneWhen[check]);
      return failed.length ? { ok: false, diff: 'Failed mission workbench checks: ' + failed.join(', ') } : { ok: true };
    } finally {
      if (priorRoot === undefined) resetElanousConfigDir();
      else setElanousConfigDir(priorRoot, priorSource);
      if (socket.listening) await new Promise<void>(resolve => socket.close(() => resolve()));
      socketDir.close();
    }
  },
}];
