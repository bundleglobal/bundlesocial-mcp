import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import pkg from "../package.json";
import { type AuthMethod, type ServerContext, type ServerMode, DEFAULT_API_URL, createClient } from "./client";
import { WRITE_ACCESS_TOOLS } from "./register-tool";
import { registerAllTools } from "./tools";

export const VERSION: string = pkg.version;

export interface CreateServerOptions {
  apiKey: string;
  apiUrl?: string;
  /** Default team id (from BUNDLESOCIAL_TEAM_ID / --team-id). */
  defaultTeamId?: string;
  /** "hosted" refuses local file paths and fetches CSV URLs through a public-only guard. Default "stdio". */
  mode?: ServerMode;
  /** Sent to the API as `x-bundle-client`. Default `mcp/<version>` (`mcp-hosted/<version>` when hosted). */
  clientId?: string;
  /** "oauth" when `apiKey` is a credential minted for an OAuth connection; changes check_setup's wording. Default "api-key". */
  auth?: AuthMethod;
  /** Register only tools a read-only OAuth connection can call: `readOnlyHint` ones, minus `WRITE_ACCESS_TOOLS`. */
  readOnly?: boolean;
  /**
   * Register the generic dispatchers: search_api_actions, call_api_read, call_api_action, and
   * list/trigger_integration_tool. Default true. When false (ChatGPT, which refuses generic tools),
   * each integration helper becomes its own get_* tool and the whole-API tools are left out.
   */
  apiActions?: boolean;
}

// Drops every tool that isn't marked read-only; the API enforces the same rule.
function readOnlyView(server: McpServer): McpServer {
  return new Proxy(server, {
    get(target, property, receiver) {
      if (property === "registerTool") {
        const register = target.registerTool.bind(target) as (...args: unknown[]) => unknown;
        return (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: unknown) =>
          config?.annotations?.readOnlyHint && !WRITE_ACCESS_TOOLS.has(name) ? register(name, config, handler) : undefined;
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const INSTRUCTIONS =
  "Tools for the bundle.social API: posting and scheduling to 14+ social platforms, comments, media uploads, analytics, team and integration management, and bulk/history imports (post history, comments, CSV). " +
  "check_setup reports whether the credentials, organization access and team resolution work. list_integrations returns connected accounts and their ids. " +
  "create_post / schedule_post target platforms by name (x, tiktok, instagram, youtube, facebook, threads, linkedin, pinterest, reddit, mastodon, discord, slack, gbp) or by integration id; platform-required fields (Reddit `sr`, Pinterest `boardName`, TikTok `privacy`, YouTube `madeForKids`/`privacyStatus`) go under `platformSettings` keyed by platform. " +
  "describe_platform returns the exact per-platform `data.<PLATFORM>` field schema for posts and comments; the same fields are documented at https://docs.bundle.social/api-reference/platform-parameters. " +
  "Team-scoped tools take an optional `teamId` (a team id or exact team name), resolved automatically when the organization has one team or a default team is configured; an organization may have many teams, one per client. " +
  "Errors come back as { error: { code, message, details } } with isError: true.";

const API_ACTIONS_NOTE =
  " search_api_actions reaches every other public API endpoint (editing or deleting published posts per platform, YouTube playlists, Google Business profile and reviews, Facebook recommendations, direct messages, automations, credits); run them with call_api_read or call_api_action.";

const HOSTED_NOTE =
  " This server runs remotely and cannot read local file paths: media and CSV sources must be public https:// URLs. For a file on the user's device, create_upload_link returns a link the user opens to add it; a client with a shell can instead call init_large_upload, PUT the bytes to the returned url (for example with curl --upload-file), then call finalize_large_upload.";

/** Build an MCP server exposing the bundle.social tools. Transport-agnostic. */
export function createServer(options: CreateServerOptions): McpServer {
  const mode: ServerMode = options.mode ?? "stdio";
  const apiActions = options.apiActions ?? true;
  const instructions = INSTRUCTIONS + (apiActions ? API_ACTIONS_NOTE : "") + (mode === "hosted" ? HOSTED_NOTE : "");
  const server = new McpServer(
    {
      name: "bundlesocial",
      title: "bundle.social",
      version: VERSION,
      websiteUrl: "https://bundle.social",
      // Shown by clients next to the server's name.
      icons: [
        { src: "https://bundle.social/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] },
        { src: "https://bundle.social/apple-touch-icon.png", mimeType: "image/png", sizes: ["180x180"] },
      ],
    },
    {
      capabilities: { tools: {} },
      instructions,
    },
  );

  const clientId = options.clientId ?? `${mode === "hosted" ? "mcp-hosted" : "mcp"}/${VERSION}`;
  const ctx: ServerContext = {
    client: createClient(options.apiKey, options.apiUrl ?? DEFAULT_API_URL, clientId),
    mode,
    auth: options.auth ?? "api-key",
    defaultTeamId: options.defaultTeamId,
    dedicatedHelpers: !apiActions,
  };
  registerAllTools(options.readOnly ? readOnlyView(server) : server, ctx, { apiActions });
  return server;
}
