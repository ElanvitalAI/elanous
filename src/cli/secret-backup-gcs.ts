import { approvedSecretCloudScope } from '../secret/sync/generation.js';

export function resolveOrganizationBackup(url: URL, stateDir: string) {
  const names = url.searchParams.get('names')?.split(',') ?? [];
  if (url.username || url.password || url.port || url.hash
    || (url.pathname && url.pathname !== '/') || [...url.searchParams].length !== 1)
    throw new Error('BACKUP_URL_INVALID');
  return approvedSecretCloudScope(stateDir, url.hostname, names);
}

export async function organizationBackupHeaders(url: string): Promise<Headers> {
  const { GoogleAuth, Compute, BaseExternalAccountClient } = await import('google-auth-library');
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/devstorage.read_write'] });
  const client = await auth.getClient();
  if (!(client instanceof Compute || client instanceof BaseExternalAccountClient))
    throw new Error('BACKUP_CLOUD_KEYLESS_IDENTITY_REQUIRED');
  const headers = new Headers();
  (await client.getRequestHeaders(url)).forEach((value, name) => headers.set(name, value));
  return headers;
}

/** A single private object per approved scope and backup identity. GCS generations fence writes. */
export function organizationBackupTransport(
  scope: ReturnType<typeof resolveOrganizationBackup>,
  transport: typeof fetch,
  authorize: typeof organizationBackupHeaders,
) {
  let observed: { id: string; generation: string } | undefined;
  return async (id: string, init: RequestInit = {}): Promise<Response> => {
    const key = `org/elanous/secret-backups/${scope.ref.split(':')[1]}/${id}.json`;
    const object = new URL(`https://storage.googleapis.com/storage/v1/b/${scope.bucket}/o/${encodeURIComponent(key)}`);
    const send = async (url: URL, request: RequestInit = {}) => {
      let headers: Headers;
      try {
        headers = await authorize(url.href);
      } catch (error) {
        if (error instanceof Error && error.message === 'BACKUP_CLOUD_KEYLESS_IDENTITY_REQUIRED') throw error;
        throw new Error('BACKUP_REMOTE_UNAVAILABLE');
      }
      init.signal?.throwIfAborted();
      headers.set('x-goog-user-project', scope.project);
      if (request.body) headers.set('content-type', 'application/json');
      try {
        return await transport(url, { ...request, headers, signal: init.signal, redirect: 'error' });
      } catch {
        throw new Error('BACKUP_REMOTE_UNAVAILABLE');
      }
    };
    if (!init.method || init.method === 'GET') {
      observed = undefined;
      object.searchParams.set('fields', 'generation');
      const metadata = await send(object);
      if (!metadata.ok) {
        await metadata.body?.cancel();
        if (metadata.status === 404) {
          observed = { id, generation: '0' };
          return Response.json({}, { status: 404 });
        }
        throw new Error('BACKUP_REMOTE_UNAVAILABLE');
      }
      const { generation } = await metadata.json() as { generation?: unknown };
      if (typeof generation !== 'string' || !/^[1-9][0-9]*$/.test(generation))
        throw new Error('BACKUP_RESPONSE_INVALID');
      object.search = new URLSearchParams({ alt: 'media', generation }).toString();
      const envelope = await send(object);
      if (!envelope.ok) {
        await envelope.body?.cancel();
        throw new Error('BACKUP_REMOTE_UNAVAILABLE');
      }
      observed = { id, generation };
      return envelope;
    }
    if (observed?.id !== id || typeof init.body !== 'string') throw new Error('BACKUP_UPLOAD_FAILED');
    const upload = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${scope.bucket}/o`);
    upload.search = new URLSearchParams({
      uploadType: 'media', name: key, ifGenerationMatch: observed.generation,
    }).toString();
    observed = undefined;
    const response = await send(upload, { method: 'POST', body: init.body });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`BACKUP_UPLOAD_FAILED:${response.status}`);
    const { generation, sha256 } = JSON.parse(init.body) as { generation: number; sha256: string };
    return Response.json({ id, generation, sha256 });
  };
}
