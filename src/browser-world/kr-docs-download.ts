import { lookup } from 'node:dns/promises';
import { writeFile } from 'node:fs/promises';
import { request as requestHttp, type IncomingMessage } from 'node:http';
import { request as requestHttps } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';

const privateV4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) privateV4.addSubnet(address, prefix);

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new BlockList();
specialV6.addSubnet('2001::', 23, 'ipv6');
specialV6.addSubnet('2001:db8::', 32, 'ipv6');
specialV6.addSubnet('2002::', 16, 'ipv6');
specialV6.addSubnet('3fff::', 20, 'ipv6');

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4: return !privateV4.check(address);
    case 6: return globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
    default: return false;
  }
}

export async function resolvePublicAddress(hostname: string, signal: AbortSignal, resolveAll: typeof lookupAll = lookupAll): Promise<string> {
  if (signal.aborted) throw signal.reason;
  const addresses = isIP(hostname) ? [{ address: hostname }] : await new Promise<Awaited<ReturnType<typeof lookupAll>>>(
    (resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      resolveAll(hostname).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    },
  );
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('RFP download requires a public network address.');
  }
  return (addresses.find(({ address }) => isIP(address) === 4) ?? addresses[0]).address;
}

function decodeFilename(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function attachmentName(disposition: string | undefined, url: URL): string {
  const extended = disposition?.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i)?.[1];
  const plain = disposition?.match(/(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  const candidates = [
    extended && decodeFilename(extended.trim()),
    plain?.[1] ?? plain?.[2],
    decodeFilename(url.pathname.split('/').at(-1) ?? ''),
  ];
  for (const candidate of candidates) {
    const name = candidate?.trim();
    if (name && /\.hwpx?$/i.test(name) && !/[\\/:*?"<>|\x00-\x1f\x7f]/.test(name)) return name;
  }
  throw new Error('RFP download must have an HWP or HWPX filename.');
}

export async function downloadRfp(
  url: URL,
  dir: string,
  policy: { maxBytes: number; timeoutMs: number },
): Promise<{ path: string; filename: string }> {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('RFP download requires a public HTTP or HTTPS URL without credentials.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const signal = AbortSignal.timeout(policy.timeoutMs);
  // Connect to the resolved IP. Preserve the original virtual host and TLS identity.
  const address = await resolvePublicAddress(hostname, signal);
  const request = url.protocol === 'https:' ? requestHttps : requestHttp;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request({
      hostname: address,
      port: url.port,
      path: url.pathname + url.search,
      headers: { host: url.host },
      servername: isIP(hostname) ? undefined : hostname,
      agent: false,
      signal,
    }, resolve);
    req.on('error', reject);
    req.end();
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  let filename: string;
  try {
    if (response.statusCode !== 200) throw new Error(`RFP download failed (HTTP ${response.statusCode}).`);
    filename = attachmentName(response.headers['content-disposition'], url);
    if (Number(response.headers['content-length']) > policy.maxBytes) throw new Error('RFP download exceeds the size limit.');
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > policy.maxBytes) throw new Error('RFP download exceeds the size limit.');
      chunks.push(chunk);
    }
  } finally {
    response.destroy();
  }

  const data = Buffer.concat(chunks);
  const signature = filename.toLowerCase().endsWith('.hwpx') ? '504b0304' : 'd0cf11e0a1b11ae1';
  if (!data.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
    throw new Error('RFP download does not match its Hangul document format.');
  }
  const path = join(dir, filename);
  await writeFile(path, data, { flag: 'wx' });
  return { path, filename };
}

function lookupAll(hostname: string) {
  return lookup(hostname, { all: true });
}
