// CHANNEL-SLACK — the Slack app manifest, as text. `slack-app-manifest.yaml` next to this file is the
// same text (a test keeps them equal) so a person can read or paste it; code uses this constant so the
// installed bundle never has to find a YAML file on disk.

export const SLACK_APP_MANIFEST_YAML = `# Elanous Slack app — paste into https://api.slack.com/apps → «Create New App» → «From a manifest».
# Socket Mode: no public URL. After creating: install to the workspace (bot token xoxb-…) and make an
# app-level token with the connections:write scope (xapp-…), then run \`eln nexus channel-bot setup slack\`.
display_information:
  name: Elanous
  description: Talk to your Elanous agent from Slack.
  background_color: "#1f2937"
features:
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
  bot_user:
    display_name: Elanous
    always_online: true
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - chat:write
      - im:history
      - im:read
      - im:write
      - channels:history
      - files:write
      - reactions:write
settings:
  event_subscriptions:
    bot_events:
      - app_mention
      - message.im
      - message.channels
      - app_uninstalled
      - tokens_revoked
  interactivity:
    is_enabled: true
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false
`;

/** «Create from manifest» link — opens api.slack.com with the manifest filled in. */
export function slackCreateAppUrl(): string {
  return `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(SLACK_APP_MANIFEST_YAML)}`;
}

/** Bot scopes the manifest asks for — the setup checks the installed token has at least these. */
export const SLACK_BOT_SCOPES = [
  'app_mentions:read', 'chat:write', 'im:history', 'im:read', 'im:write', 'channels:history', 'files:write', 'reactions:write',
] as const;
