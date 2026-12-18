import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type ServerContext, resolveTeamId, teamIdSchema } from "../client";
import { jsonResult } from "../errors";
import {
  INTEGRATION_TOOLS,
  TIKTOK_ADVERTISING_TERMS_URL,
  TIKTOK_AUTHORIZATION_DAYS,
  tiktokAdTermsPending,
  dedicatedHelperName,
  listIntegrationTools,
  rewriteHelperRefs,
  runIntegrationTool,
  runTiktokAdAuthorization,
} from "../integration-tools";
import { registerTool } from "../register-tool";

// Input fields of the dedicated get_* helper tools, by the param names the helpers use.
const HELPER_PARAMS: Record<string, z.ZodTypeAny> = {
  subreddit: z.string().min(1).describe('Subreddit, e.g. "r/test".'),
  regionCode: z.string().min(1).describe('Region code, e.g. "US".'),
  maxResults: z.number().int().min(1).describe("How many results to return."),
  q: z.string().min(1).describe("Search text."),
  scope: z.enum(["people", "organizations", "all"]).describe("Who to search for."),
  limit: z.number().int().min(1).describe("How many results to return."),
  fields: z.array(z.string()).describe("Location fields to return."),
  languageCode: z.string().min(1).describe('Language code, e.g. "en".'),
  filter: z.string().describe("Filter on the category name."),
  pageSize: z.number().int().min(1).describe("Results per page."),
  pageToken: z.string().describe("Page token from the previous result."),
  view: z.string().describe('"BASIC" or "FULL".'),
  audioType: z.enum(["original_sound", "music"]).describe("Kind of audio to search."),
  searchQuery: z.string().describe("Search text."),
  username: z.string().min(1).describe("Instagram username, without @."),
  dateRange: z.enum(["1DAY", "7DAY", "30DAY"]).describe("Trending window."),
  genre: z.string().describe("Music genre."),
  postId: z.string().min(1).describe("bundle.social post id. Pass this or platformPostId."),
  platformPostId: z.string().min(1).describe("TikTok post id (item_id). Pass this or postId."),
};

const PLATFORM_LABEL: Record<string, string> = {
  reddit: "Reddit",
  youtube: "YouTube",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  gbp: "Google Business",
  tiktok: "TikTok",
};

// "reddit:flairs" → "Get Reddit flairs".
const helperTitle = (id: string) => {
  const [platform, name] = id.split(":");
  return `Get ${PLATFORM_LABEL[platform] ?? platform} ${name.replace(/-/g, " ")}`;
};

/** Each helper as its own read-only tool, for clients that refuse a generic dispatcher (ChatGPT). */
function registerDedicatedHelpers(server: McpServer, ctx: ServerContext): void {
  for (const helper of INTEGRATION_TOOLS) {
    const required = new Set(helper.requiredParams ?? []);
    const inputSchema: Record<string, z.ZodTypeAny> = { teamId: teamIdSchema };
    for (const param of [...(helper.requiredParams ?? []), ...(helper.optionalParams ?? [])]) {
      const schema = HELPER_PARAMS[param] ?? z.string();
      inputSchema[param] = required.has(param) ? schema : schema.optional();
    }
    registerTool(
      server,
      dedicatedHelperName(helper.id),
      { title: helperTitle(helper.id), description: helper.description, inputSchema, annotations: { readOnlyHint: true } },
      async ({ teamId, ...params }: Record<string, unknown>) => {
        const id = await resolveTeamId(ctx, teamId as string | undefined);
        return jsonResult(await runIntegrationTool(ctx.client, id, helper.id, params));
      },
    );
  }
}

export function registerIntegrationToolHelpers(server: McpServer, ctx: ServerContext): void {
  if (ctx.dedicatedHelpers) registerDedicatedHelpers(server, ctx);
  else registerGenericHelpers(server, ctx);
  registerTiktokAdAuthorization(server, ctx);
}

function registerGenericHelpers(server: McpServer, ctx: ServerContext): void {
  registerTool(
    server,
    "list_integration_tools",
    {
      title: "List integration helper tools",
      description:
        "List the read-only platform helper tools callable via trigger_integration_tool — e.g. fetch subreddit flairs, YouTube categories/playlists/regions, LinkedIn mentions, Instagram locations, Google Business categories, TikTok trending music, the Spark Ads code of a TikTok post. Each entry has a `method` id and the params it accepts. Use these to discover values the API needs (flair ids, category ids, mention URNs, …).",
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => jsonResult({ tools: listIntegrationTools() }),
  );

  registerTool(
    server,
    "trigger_integration_tool",
    {
      title: "Call an integration helper tool",
      description:
        'Call one of the read-only platform helper tools (see list_integration_tools), e.g. method "reddit:flairs" with params {"subreddit":"r/test"}. Returns the raw result.',
      inputSchema: {
        method: z.string().min(1).describe('Tool method id, e.g. "reddit:flairs", "youtube:categories", "linkedin:mentions" (call list_integration_tools first).'),
        params: z.record(z.string(), z.unknown()).optional().describe("Parameters for the tool as a JSON object, e.g. {\"subreddit\":\"r/test\"}."),
        teamId: teamIdSchema,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ method, params, teamId }) => {
      const id = await resolveTeamId(ctx, teamId);
      return jsonResult(await runIntegrationTool(ctx.client, id, method, params ?? {}));
    },
  );
}

function registerTiktokAdAuthorization(server: McpServer, ctx: ServerContext): void {
  const description =
    'Turn ad authorization of a public TikTok post on ("enable"), add days to its code or issue a new one after it was turned off ("extend"), or turn it off ("disable"; TikTok refuses while the post runs in an active Spark Ad). enable and extend return the Spark Ads code to share with an advertiser. Turning it on agrees to TikTok\'s Advertising Content Terms of Service for that post on the user\'s behalf: enable does nothing until acceptAdvertisingTerms is true, which only the user can decide after seeing the terms and the post. Address the post with exactly one of postId (bundle.social post) or platformPostId (TikTok item_id). Read the current code with trigger_integration_tool method "tiktok:ad-authorization".';
  registerTool(
    server,
    "manage_tiktok_ad_authorization",
    {
      title: "Manage TikTok Spark Ads authorization",
      description: ctx.dedicatedHelpers ? rewriteHelperRefs(description) : description,
      inputSchema: {
        action: z.enum(["enable", "extend", "disable"]).describe("enable, extend or disable."),
        postId: z.string().min(1).optional().describe("bundle.social post published to TikTok. Pass this or platformPostId."),
        platformPostId: z
          .string()
          .min(1)
          .optional()
          .describe("TikTok post ID (item_id) of a public post on the team's TikTok account. Pass this or postId."),
        authorizationDays: z
          .number()
          .int()
          .optional()
          .describe(`enable/extend only: code validity in days, one of ${TIKTOK_AUTHORIZATION_DAYS.join(", ")}. Default 30.`),
        acceptAdvertisingTerms: z
          .boolean()
          .optional()
          .describe(
            `enable only: true once the user has read TikTok's Advertising Content Terms of Service (${TIKTOK_ADVERTISING_TERMS_URL}) and agreed to them for this post. Never set it on the user's behalf.`,
          ),
        teamId: teamIdSchema,
      },
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ action, teamId, acceptAdvertisingTerms, ...params }) => {
      // Agreeing to TikTok's terms is the user's call, per post: without it enable only shows what it would accept.
      if (action === "enable" && acceptAdvertisingTerms !== true) {
        return jsonResult(tiktokAdTermsPending(params));
      }
      const id = await resolveTeamId(ctx, teamId);
      return jsonResult(await runTiktokAdAuthorization(ctx.client, id, action, params));
    },
  );
}
