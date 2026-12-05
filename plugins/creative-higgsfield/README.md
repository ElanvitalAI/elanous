# Higgsfield creative tools

Install the Higgsfield CLI on the daemon host. Store a JSON object with the CLI's current `access_token`, `auth_version`, `expires_at`, `token_type`, and billing `workspace_id` in the secret named by the creative policy. Supply the JSON through `eln secret set higgsfield.oauth --stdin` from a private input stream. Replace the stored access credential when it expires.

The tools submit jobs asynchronously. Chat and MCP callers can retrieve those jobs with `creative_jobs`. The existing remote Higgsfield connector continues to provide its interactive app. The declarative tools use the CLI for quoted submissions. Photoshoot and marketplace workflows return enhanced prompts, which can then be submitted through the quoted generation tool.

After landing, use the owner connection to request one image and verify the quoted credits, returned job ID, completed job lookup, and the remote connector's interactive generation widget.
