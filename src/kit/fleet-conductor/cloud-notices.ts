// SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW — AWS tells HQ itself that it takes a spot back.
// S: a spot says it over a connection of its own (spot-move.ts). Q: who says it when that machine cannot answer? A: the cloud. One EventBridge rule
//    puts the two notices of EC2 into one SQS queue, and the listener keeps one long poll on it. No address at HQ is open to the outside.
// A message only names a machine: it counts when that machine is a running spot in our ledger, and it stops nothing and deletes nothing.
// 세 얼굴: 관측 = `cloud-line` events (lost, back) ⊕ `spot-move` heard / 판단 근거 = the machine number in our ledger / 수복과 인계 = the poll starts
//          again by itself; a message that was not dealt with comes back to the next listener after the queue's visibility time.
import { execFile } from 'node:child_process';

export interface CloudLinePolicy { readonly region: string; readonly queue: string; /** the time EC2 leaves after its notice */ readonly noticeSec: number; readonly adviceMin: number; readonly waitSec: number; readonly retrySec: number; readonly lostSec: number; readonly staleSec: number }
export interface CloudNotice { readonly kind: 'interrupt' | 'rebalance'; readonly instanceId: string; readonly at: string }
export interface CloudMessage { readonly receipt: string; readonly notice: CloudNotice | null }
/** The two calls on the queue. A failed read is null, an empty one is []. */
export interface CloudQueue { receive(): Promise<readonly CloudMessage[] | null>; done(receipts: readonly string[]): Promise<void>; close?(): void }

const KINDS: Record<string, CloudNotice['kind']> = { 'EC2 Spot Instance Interruption Warning': 'interrupt', 'EC2 Instance Rebalance Recommendation': 'rebalance' };
/** What EventBridge wrote · anything else is null: it is taken off the queue and does nothing. */
export function readNotice(body: string): CloudNotice | null {
  try {
    const m = JSON.parse(body) as { source?: unknown; 'detail-type'?: unknown; time?: unknown; detail?: Record<string, unknown> };
    const kind = KINDS[String(m['detail-type'])], id = m.detail?.['instance-id'], action = m.detail?.['instance-action'];
    if (m.source !== 'aws.ec2' || !kind || typeof id !== 'string' || !/^i-[0-9a-f]{8,32}$/.test(id) || typeof m.time !== 'string' || !Number.isFinite(Date.parse(m.time))) return null;
    return kind === 'interrupt' && !['terminate', 'stop', 'hibernate'].includes(String(action)) ? null : { kind, instanceId: id, at: m.time };
  } catch { return null; }
}

/** The live queue, through the aws command and the login HQ already has. */
export function awsQueue(p: CloudLinePolicy): CloudQueue {
  let child: ReturnType<typeof execFile> | null = null, url = '';
  const aws = (args: string[], timeoutSec: number): Promise<string | null> => new Promise(ok => {
    child = execFile('aws', ['sqs', ...args, '--region', p.region, ...(url ? ['--queue-url', url] : []), '--output', 'json'], { encoding: 'utf8', timeout: timeoutSec * 1000, killSignal: 'SIGKILL',
      env: { ...process.env, PATH: `${process.env.PATH ?? ''}:/opt/homebrew/bin:/usr/local/bin` } }, (e, out) => ok(e ? null : out));
  });
  return {
    async receive() {
      if (!url) try { url = (JSON.parse(await aws(['get-queue-url', '--queue-name', p.queue], 10) ?? '') as { QueueUrl: string }).QueueUrl; } catch { return null; }
      const out = await aws(['receive-message', '--wait-time-seconds', String(p.waitSec), '--max-number-of-messages', '10'], p.waitSec + 10);
      if (out === null) return null;
      try { return ((JSON.parse(out.trim() || '{}') as { Messages?: { Body: string; ReceiptHandle: string }[] }).Messages ?? []).map(m => ({ receipt: m.ReceiptHandle, notice: readNotice(m.Body) })); } catch { return null; }
    },
    async done(receipts) {
      if (receipts.length) await aws(['delete-message-batch', '--entries', JSON.stringify(receipts.map((r, i) => ({ Id: String(i), ReceiptHandle: r })))], p.waitSec);
    },
    close() { child?.kill('SIGKILL'); },
  };
}

/** One long poll after the other until `open` says no. `take` = a notice of ours was dealt with (false = this listener is no longer the one). */
export async function cloudLine(q: CloudQueue, p: CloudLinePolicy, o: { open(): boolean; take(n: CloudNotice): boolean; say(step: 'lost' | 'back', sec: number): void; /** the queue answered, also with nothing in it */ answered?(): void; now?(): number }): Promise<void> {
  const now = o.now ?? Date.now; let good = now(), lost = false;
  while (o.open()) {
    const got = await q.receive().catch(() => null);
    if (got === null) {
      const sec = Math.round((now() - good) / 1000);
      if (!lost && sec > p.lostSec) { lost = true; o.say('lost', sec); }
      if (o.open()) await new Promise(r => setTimeout(r, p.retrySec * 1000)); // the call failed at once: do not ask in a tight circle
      continue;
    }
    if (lost) { lost = false; o.say('back', Math.round((now() - good) / 1000)); }
    good = now(); o.answered?.();
    const over: string[] = [];
    for (const m of got) if (!m.notice || good - Date.parse(m.notice.at) > p.staleSec * 1000 || o.take(m.notice)) over.push(m.receipt);
    await q.done(over).catch(() => { /* it comes back, and the second time changes nothing */ });
  }
}
