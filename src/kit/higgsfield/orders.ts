import { createHash, randomUUID } from 'node:crypto';
import { appendFile, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HiggsfieldFailure } from './auth.js';

/** One paid order: written down before it is sent, forgotten when its file is saved or the supplier says it failed. */
export interface Order { asked: string; id?: string; statusUrl?: string; tries?: number; /** The person was told that this one may already be paid. */ told?: boolean }

/** The same wish has the same name: way of paying, kind, words, length and the pictures themselves. */
export async function orderKey(parts: unknown, images: readonly (string | Blob)[]): Promise<string> {
  const hash = createHash('sha256').update(JSON.stringify(parts));
  for (const image of images) hash.update('\0').update(typeof image === 'string' ? image : Buffer.from(await image.arrayBuffer()));
  return hash.digest('hex').slice(0, 32); // not-policy: length of a file name
}

/** Orders live beside the files they will become, so a restart finds them again. */
export class Orders {
  constructor(private readonly dir: string, private readonly keptMs: number) {}

  #file(key: string) { return join(this.dir, `.order-${key}.json`); }

  async read(key: string): Promise<Order | undefined> {
    const order = await readFile(this.#file(key), 'utf8').then(text => JSON.parse(text) as Order, () => undefined);
    const age = Date.now() - Date.parse(order?.asked ?? '');
    if (!order) return undefined;
    if (age < this.keptMs && (order.id === undefined || typeof order.id === 'string')) return order;
    await this.giveUp(key, order, 'too-old');
    return undefined;
  }

  /** An order that cannot be written down is not sent: without its number a paid result would be lost. */
  async write(key: string, order: Order): Promise<void> {
    const temporary = join(this.dir, `.order-${randomUUID()}.partial`);
    try {
      await writeFile(temporary, JSON.stringify(order), { flag: 'wx', mode: 0o600 });
      await rename(temporary, this.#file(key));
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
      throw new HiggsfieldFailure('order-not-kept');
    }
  }

  /** Nobody fetches this order any more, but it may be paid: its number stays in a list beside the films. */
  async giveUp(key: string, order: Order, why: 'not-fetched' | 'ordered-again' | 'too-old'): Promise<void> {
    const line = JSON.stringify({ order: order.id ?? null, asked: order.asked, why, given_up: new Date().toISOString() }) + '\n';
    const listed = await appendFile(join(this.dir, 'unfetched-orders.jsonl'), line, { mode: 0o600 }).then(() => true, () => false);
    // A list that cannot be written keeps the order where it is.
    if (listed) await this.drop(key);
  }

  async drop(key: string): Promise<void> { await rm(this.#file(key), { force: true }).catch(() => {}); }
}
