'use client';

import { useEffect, useState } from 'react';
import { MISSION_WORKBENCH_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { MissionWorkbenchSession } from '../../../../../src/els/mission-workbench-types';
import type { DaemonClient } from '@/lib/daemon-client';
import { MissionTerminal } from './MissionTerminal';
import { COMPUTER_ONLY, isComputerOnly } from '@/lib/computer-only';
import { useWords } from '@/lib/screen-words';

type Session = MissionWorkbenchSession & { workerKind?: string };

function MissionCard({ mission, client, refresh }: {
  mission: Session;
  client: DaemonClient;
  refresh: () => void;
}) {
  const [detailed, setDetailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const t = useWords();

  const [preview, setPreview] = useState('');
  const path = MISSION_WORKBENCH_PATH + '?' + new URLSearchParams({
    pane: mission.pane, startedAt: String(mission.startedAt),
  });

  async function artifact(name: string, download: boolean) {
    setError('');
    try {
      const response = await client.fetchResponse(path + '&artifact=' + encodeURIComponent(name));
      if (!response.ok) throw new Error('Artifact unavailable');
      if (!download) {
        setPreview(await response.text());
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      setError('Could not open the mission artifact.');
    }
  }

  async function answer(approvalId: string, approved: boolean) {
    setBusy(true);
    setError('');
    try {
      await client.fetchJson(MISSION_WORKBENCH_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pane: mission.pane, approvalId, approved }),
      });
    } catch (failure) {
      setError(isComputerOnly(failure) ? COMPUTER_ONLY : 'Could not answer this approval. Check whether it was already answered.');
    } finally {
      refresh();
      setBusy(false);
    }
  }

  return <section className="flex min-h-0 flex-1 flex-col gap-3" aria-label="Mission">
    <h2 className="font-semibold">{mission.goal}</h2>
    <div className="flex gap-3" role="group" aria-label="Mission view">
      <button type="button" aria-pressed={!detailed} onClick={() => setDetailed(false)}>Simple</button>
      <button type="button" aria-pressed={detailed} onClick={() => setDetailed(true)}>Detailed</button>
    </div>
    {error && <p role="alert">{error === COMPUTER_ONLY ? t(error) : error}</p>}
    <ol className="space-y-1" aria-label="Mission steps">
      {mission.steps.map((step, index) => <li key={index}
        aria-current={mission.currentStep === index + 1 ? 'step' : undefined}>
        <span className="mr-2">{({ done: 'Done', doing: 'In progress', blocked: 'Blocked', todo: 'To do' })[step.status]}</span>
        {step.title}
        {step.note && <p className="text-muted-foreground">{step.note}</p>}
      </li>)}
    </ol>
    {mission.approvals.map(card => <div className="flex flex-wrap gap-3 rounded border p-2" key={card.id}>
      <span>{card.title}</span>
      <button type="button" disabled={busy} onClick={() => void answer(card.id, true)}>Approve</button>
      <button type="button" disabled={busy} onClick={() => void answer(card.id, false)}>Reject</button>
    </div>)}
    {!!mission.artifacts?.length && <section aria-label="Artifacts">
      <h3 className="font-medium">Artifacts</h3>
      <ul>{mission.artifacts.map(name => <li key={name} className="flex flex-wrap gap-3">
        <span>{name}</span>
        {name.endsWith('.md') && <button type="button" onClick={() => void artifact(name, false)}>Preview</button>}
        <button type="button" onClick={() => void artifact(name, true)}>Download</button>
      </li>)}</ul>
      {preview && <pre className="max-h-64 overflow-auto whitespace-pre-wrap">{preview}</pre>}
    </section>}
    {detailed && <>
      <p>Commands run {mission.commands}{mission.workerKind && ` · Worker ${mission.workerKind}`}</p>
      <ol aria-label="Recording timeline">
        <li>Mission started <time>{new Date(mission.startedAt).toLocaleString()}</time></li>
        {mission.recordingStartedAt !== undefined && <li>Recording started <time>{new Date(mission.recordingStartedAt).toLocaleString()}</time></li>}
        {mission.recordingEndedAt !== undefined && <li>Recording saved <time>{new Date(mission.recordingEndedAt).toLocaleString()}</time></li>}
        {mission.recording === 'idle' && mission.recordingStartedAt === undefined && <li>No recording</li>}
        {mission.endedAt !== undefined && <li>Mission ended <time>{new Date(mission.endedAt).toLocaleString()}</time></li>}
      </ol>
      {mission.endedAt === undefined && <MissionTerminal client={client} path={path} />}
    </>}
  </section>;
}

export function MissionWorkbench({ client, onClose }: { client: DaemonClient; onClose: () => void }) {
  const [missions, setMissions] = useState<Session[]>();
  const [selection, setSelection] = useState('');
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState<false | 'refresh' | 'computer'>(false);
  const t = useWords();
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await client.fetchJson<{ missions: Session[] }>(MISSION_WORKBENCH_PATH, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setMissions(next.missions);
        setFailed(false);
      } catch (failure) {
        if (!controller.signal.aborted) setFailed(isComputerOnly(failure) ? 'computer' : 'refresh');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void load(), 2_000);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, revision]);
  const mission = missions?.find(row => row.pane === selection) ?? missions?.[0];

  return <div className="flex h-full flex-col gap-3 overflow-auto p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-lg font-semibold">Mission workbench</h1>
      <button type="button" onClick={onClose}>Back to terminals</button>
    </div>
    {failed && <p role="alert">{failed === 'computer' ? t(COMPUTER_ONLY) : 'Could not refresh missions.'}</p>}
    {mission
      ? <>
        {missions && missions.length > 1 && <select aria-label="Mission" value={mission.pane}
          onChange={event => setSelection(event.currentTarget.value)}>
          {missions.map(row => <option key={row.pane} value={row.pane}>{row.goal}</option>)}
        </select>}
        <MissionCard key={JSON.stringify([mission.pane, mission.startedAt])}
          mission={mission} client={client} refresh={() => setRevision(value => value + 1)} />
      </>
      : !failed && <p role="status">{missions ? 'No missions.' : 'Loading missions…'}</p>}
  </div>;
}
