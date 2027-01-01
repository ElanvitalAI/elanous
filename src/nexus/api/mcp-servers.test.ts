import { expect, test } from 'bun:test';
import type { OwnToolServers } from '../../mcp/own-tool-servers.js';
import { tryHandleMcpServers } from './mcp-servers.js';
import { MCP_SERVERS_PATH } from './mcp-servers-contract.js';

const heard: unknown[] = [];
const answer = { servers: [], available: true };
const servers: OwnToolServers = {
  list: () => answer, check: async () => answer,
  add: async (input) => { heard.push(input); return answer; }, change: async (id, input) => { heard.push([id, input]); return answer; }, remove: async (id) => { heard.push(id); return answer; },
};
const auth = { bearerToken: 'owner-token' };
const ask = (method: string, path = '', body?: unknown, token = 'owner-token') => tryHandleMcpServers(
  new Request(`http://127.0.0.1${MCP_SERVERS_PATH}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  `${MCP_SERVERS_PATH}${path}`, auth, servers);

test('only the owner, only the fields of the contract', async () => {
  expect((await ask('GET', '', undefined, 'other'))!.status).toBe(401);
  expect((await tryHandleMcpServers(new Request(`http://127.0.0.1${MCP_SERVERS_PATH}`), MCP_SERVERS_PATH, { bearerToken: 'owner-token', noAuth: true }, servers))!.status).toBe(401);
  expect((await ask('GET'))!.status).toBe(200);
  // The dialect of the first draft of the page: refused, not half heard.
  expect((await ask('POST', '', { url: 'https://a.example', apiKey: 'x', allowPrivateNetwork: true }))!.status).toBe(400);
  expect((await ask('POST', '', { name: 'a', address: 'https://a.example', confirmPrivate: 'yes' }))!.status).toBe(400);
  expect(heard).toEqual([]);
  expect((await ask('POST', '', { name: 'a', address: 'https://a.example' }))!.status).toBe(201);
  expect((await ask('PATCH', '/a', { enabled: false }))!.status).toBe(200);
  expect((await ask('DELETE', '/a'))!.status).toBe(200);
  expect((await ask('PUT', '/a', {}))!.status).toBe(405);
  expect(heard).toEqual([{ name: 'a', address: 'https://a.example' }, ['a', { enabled: false }], 'a']);
  expect(await tryHandleMcpServers(new Request('http://127.0.0.1/v1/other'), '/v1/other', auth, servers)).toBeUndefined();
});
