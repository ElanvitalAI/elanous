// Type-only leaf for the outbound channel connector contract (CHAIN-CUT-2). router.ts re-exports these and binds
// `ChannelAdapter = ChannelAdapterContract<UserConfig, RouterDeps>`; plugins/core/types.ts imports from here so the plugin
// type surface never pulls the outbound router runtime (telegram · pushcut · delivery ledger) into a typecheck program.
import type { OutboundChannelType, OutboundMsg } from './format.js';

/** The adapter's capability declaration is explicit: a feature is unavailable unless
 * the connector implements it. Send-only webhooks must not claim inbound support. */
export interface ChannelCapabilities {
  send: boolean;
  receive: boolean;
  thread: boolean;
  topic: boolean;
  persona: boolean;
  channelLifecycle: boolean;
  permissions: boolean;
  commands: boolean;
  attachments: boolean;
  buttons: boolean;
  choices: boolean;
  deliveryConfirmation: boolean;
  rateLimit: boolean;
}

export interface ChannelEnvelope {
  text: string;
  kind: string;
  channel?: string;
  senderId?: string;
  messageId?: string | number;
  threadId?: string;
  topicId?: string;
  persona?: { name: string; avatarUrl?: string };
  attachments?: readonly { url: string; name?: string }[];
  buttons?: readonly { label: string; value: string }[];
  choices?: readonly { label: string; value: string }[];
}

export interface OutboundChannelConfig {
  type: OutboundChannelType | (string & {});
  /** discord: full webhook URL (required). pushcut: webhook URL — when
   *  omitted the adapter falls back to the API-key client
   *  (~/.elanous/pushcut.json) with `notification`. */
  webhookUrl?: string;
  /** pushcut API-key path: notification name — must be allowlisted in
   *  ~/.elanous/pushcut.json `allowedNotificationNames`. */
  notification?: string;
}

export interface ChannelResult {
  type: string;
  ok: boolean;
  /** Failure reason — never contains webhook URLs (secret-safe). */
  error?: string;
}

/** Plugin contract; optional operations may only be advertised when implemented.
 * `send` returns the same ChannelResult shape used by the existing delivery ledger. */
export interface ChannelAdapterContract<Cfg, Deps> {
  readonly type: string;
  readonly capabilities: ChannelCapabilities;
  send(config: OutboundChannelConfig, message: OutboundMsg, cfg: Cfg, deps: Deps): Promise<ChannelResult>;
  receive?: (payload: unknown) => ChannelEnvelope | null | Promise<ChannelEnvelope | null>;
  createChannel?: (name: string) => Promise<string>;
  archiveChannel?: (id: string) => Promise<void>;
  checkPermission?: (action: string) => Promise<boolean>;
  registerCommands?: (commands: readonly string[]) => Promise<void>;
  confirmDelivery?: (messageId: string) => Promise<boolean>;
  retryAfterMs?: (result: ChannelResult) => number | undefined;
  /** Validate a plugin's channel entry before it becomes eligible for routing.
   *  Unknown or invalid entries stay disabled rather than falling back to a different channel. */
  parseConfig?: (raw: Record<string, unknown>) => OutboundChannelConfig | undefined;
}
