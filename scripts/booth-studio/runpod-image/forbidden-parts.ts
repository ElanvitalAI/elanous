import { parse } from 'yaml';

type PartsReceipt = { pipFreeze: string[]; paths: string[] };

export function parseWorkerPartsPolicy(source: string): string[] {
  const entries: unknown = parse(source)?.forbidden;
  if (!Array.isArray(entries) || !entries.length
    || !entries.every(name => typeof name === 'string' && /^[a-z][a-z0-9]*$/.test(name))
    || new Set(entries).size !== entries.length) {
    throw new Error('Invalid worker parts policy');
  }
  return entries;
}

export function judgeWorkerParts(receipt: PartsReceipt, forbidden: string[]) {
  if (![receipt?.pipFreeze, receipt?.paths].every(list => Array.isArray(list)
    && list.every(item => typeof item === 'string' && item.trim()))
    || !receipt.pipFreeze.length || !receipt.paths.length) {
    throw new Error('Invalid worker parts receipt');
  }
  const names = [
    ...receipt.pipFreeze.map(line => line.trim().split(/[\s<>=!~\[]/, 1)[0]),
    ...receipt.paths.flatMap(path => path.split('/')),
  ].map(name => name.toLowerCase());
  const hits = forbidden.filter(name => {
    const pattern = new RegExp('(^|[^a-z0-9])' + name + (name === 'hunyuan3d' ? '' : '($|[^a-z0-9])'));
    return names.some(part => pattern.test(part));
  });
  return { ok: hits.length === 0, hits };
}

export async function handleWorkerPartsEvent(event: { receiptPath: string; policyPath: string }) {
  const forbidden = parseWorkerPartsPolicy(await Bun.file(event.policyPath).text());
  return judgeWorkerParts(await Bun.file(event.receiptPath).json(), forbidden);
}
