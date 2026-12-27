import { PlaybookRunner, type RunRecord } from './index.js';

const raw = process.env.ELANOUS_PLAYBOOK_WORKER;
if (!raw) throw new Error('playbook worker payload missing');
const payload = JSON.parse(raw) as { root: string; stateRoot: string; by: string; commit?: string; id: string; options: { machine?: string; kind?: string; commit?: string; inputs?: Record<string, unknown>; replayOf?: string } };
const runner = new PlaybookRunner({
  root: payload.root,
  stateRoot: payload.stateRoot,
  by: payload.by,
  ...(payload.commit ? { commit: payload.commit } : {}),
  onRunCreated: (row: RunRecord) => process.stdout.write(`PLAYBOOK_CREATED:${JSON.stringify(row)}\n`),
});
try {
  await runner.run(payload.id, payload.options);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
}
