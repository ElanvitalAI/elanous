/** OWN-TOOL-SERVERS — what the settings page and the daemon say to each other about the person's tool servers. One home for both sides:
 *  the page imports this file, so it stays without imports. */
export const MCP_SERVERS_PATH = '/v1/nexus/mcp-servers';

export type McpServerState = 'ready' | 'off' | 'connecting' | 'wrong-key' | 'needs-key' | 'not-answering' | 'not-a-tool-server' | 'failed';

export interface McpServerView {
  id: string;
  name: string;
  /** Without what stands after a `?`; absent for a program of this computer that was set up in the terminal. */
  address?: string;
  /** Whether a key is stored. The key itself is never sent. */
  hasKey: boolean;
  enabled: boolean;
  state: McpServerState;
  tools: string[];
  /** False: set up in the terminal as a program, so only the terminal changes it. */
  editable: boolean;
}

/** `GET` and `POST …/check`; every change answers with the whole list too. */
export interface McpServersAnswer {
  servers: McpServerView[];
  /** False: tool servers are switched off for this whole computer. */
  available: boolean;
  /** The server this request added or changed. */
  id?: string;
}

/** `POST` */
export interface McpServerAdd {
  name: string;
  address: string;
  key?: string;
  /** The person said yes to an address of this computer or their own network. */
  confirmPrivate?: boolean;
}

/** `PATCH …/<id>` */
export interface McpServerChange {
  enabled?: boolean;
  key?: string;
}

export const MCP_SERVER_REFUSALS = [
  'name-needed', 'name-taken', 'address-needed', 'address-not-web', 'address-carries-secret', 'https-needed', 'address-not-found',
  'confirm-private', 'key-invalid', 'not-found', 'not-editable', 'unauthorized', 'bad-request', 'failed',
] as const;
export type McpServerRefusal = typeof MCP_SERVER_REFUSALS[number];

export interface McpServerRefused {
  error: McpServerRefusal;
}
