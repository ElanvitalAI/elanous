import { handleLlmHostsConfig } from '../../../nexus/api/llm-hosts-config.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BRAIN-GRADE-APEX',
  title: '몸 체급과 독립적인 apex 설정과 기존 입력 호환성',
  async run(ctx) {
    const hosts = [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }];
    const request = (method: string, body?: unknown) => handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts', {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const failures: string[] = [];
    try {
      for (const weight of ['feather', 'normal', 'heavy']) {
        const put = await request('PUT', { hosts, body: { weight }, brain: { judge: { grade: 'apex' } } });
        const get = await request('GET');
        const value = await get.json() as { brain?: { judge?: { grade?: string } } };
        if (put.status !== 200 || value.brain?.judge?.grade !== 'apex') failures.push(`${weight}: apex not retained`);
      }
      const rejected = await request('PUT', { hosts: [{ name: 'other', kind: 'ollama', endpoint: 'http://other' }], brain: { judge: { grade: 'invalid' } } });
      const rejection = await rejected.json() as { error?: string; detail?: string };
      const retained = await (await request('GET')).json() as { hosts?: unknown; brain?: unknown };
      if (rejected.status !== 400 || rejection.error !== 'invalid-body' || rejection.detail !== 'body must be a JSON array of host configs' || JSON.stringify(retained.hosts) !== JSON.stringify(hosts) || JSON.stringify(retained.brain) !== JSON.stringify({ judge: { grade: 'apex' } })) failures.push('invalid grade preservation');
      const invalid = await request('PUT', { hosts, body: { weight: 'heavy' } });
      if (invalid.status !== 400 || (await invalid.json() as { error?: string }).error !== 'invalid-body') failures.push('object compatibility');
      const array = await request('PUT', hosts);
      const afterArray = await (await request('GET')).json() as { brain?: unknown };
      if (array.status !== 200 || afterArray.brain !== undefined) failures.push('array compatibility');
      await request('DELETE');
      const afterDelete = await (await request('GET')).json() as { brain?: unknown };
      if (afterDelete.brain !== undefined) failures.push('clear');
    } finally {
      await request('DELETE');
    }
    ctx.recorder.event('judge-config', { failures });
    return failures.length ? { ok: false, diff: failures.join('; '), reason: failures.join('; ') } : { ok: true };
  },
}];
