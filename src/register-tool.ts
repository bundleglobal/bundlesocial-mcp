import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z, ZodRawShape } from "zod";
import { errorResult, type ToolResult } from "./errors";
import { dedicatedHelperName, INTEGRATION_TOOLS } from "./integration-tools";

type InferShape<Shape extends ZodRawShape> = { [K in keyof Shape]: z.infer<Shape[K]> };

export interface ToolConfig<Shape extends ZodRawShape> {
  title?: string;
  description: string;
  inputSchema?: Shape;
  annotations?: {
    readOnlyHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  /** Client-specific tool metadata, e.g. `openai/fileParams` for ChatGPT file inputs. */
  _meta?: Record<string, unknown>;
}

/**
 * Tools that publish to, or fetch from, places outside the user's bundle.social account (social platforms,
 * arbitrary URLs, the open API surface). Everything else stays inside the account.
 */
export const OPEN_WORLD_TOOLS = new Set([
  "create_post",
  "schedule_post",
  "update_post",
  "delete_post",
  "retry_post",
  "create_comment",
  "update_comment",
  "delete_comment",
  "retry_comment",
  "act_on_imported_comment",
  "manage_tiktok_ad_authorization",
  "connect_integration",
  "create_integration_portal_link",
  "trigger_integration_tool",
  "upload_media",
  "create_post_csv_import",
  "call_api_action",
  // Fetch from the platform now.
  "validate_post",
  "check_integration_connection",
  "refresh_integration_channels",
  "refresh_integration_profile",
  "refresh_analytics",
  "create_post_import",
  "retry_post_import",
  "create_comment_import",
  // The get_* helpers (ChatGPT tool set) query the platforms live.
  ...INTEGRATION_TOOLS.map((tool) => dedicatedHelperName(tool.id)),
]);

/**
 * Write tools a client should confirm loudly: they delete, replace a current setting, or put something in public.
 * Every other write tool only adds or changes things inside the account, so it isn't marked destructive.
 */
export const DESTRUCTIVE_TOOLS = new Set([
  // Can't be undone.
  "delete_post",
  "delete_comment",
  "delete_media",
  "delete_media_many",
  "delete_imported_posts",
  "delete_team",
  "disconnect_integration",
  "reconnect_posts",
  // Replace or clear a current setting.
  "update_team",
  "set_integration_channel",
  "unset_integration_channel",
  "set_posting_queue",
  // Posts publicly.
  "create_post",
  "schedule_post",
  "update_post",
  "retry_post",
  "create_comment",
  "update_comment",
  "retry_comment",
  "act_on_imported_comment",
  "create_post_csv_import",
  "manage_tiktok_ad_authorization",
  // Any endpoint, deletes included.
  "call_api_action",
]);

/** Tools that change nothing but call a POST endpoint, which the API refuses on a read-only connection. */
export const WRITE_ACCESS_TOOLS = new Set(["validate_post"]);

/** Every hint as an explicit boolean, as both the Claude and ChatGPT directories require. */
export function explicitAnnotations(name: string, annotations: ToolConfig<ZodRawShape>["annotations"] = {}) {
  const readOnlyHint = annotations.readOnlyHint === true;
  return {
    ...annotations,
    readOnlyHint,
    destructiveHint: !readOnlyHint && DESTRUCTIVE_TOOLS.has(name),
    openWorldHint: OPEN_WORLD_TOOLS.has(name),
  };
}

/**
 * Register a tool whose handler always returns a structured result — thrown
 * errors (incl. SDK `ApiError`s and `McpToolError`s) become the standard
 * `{ error: { code, message, details? } }` envelope with `isError: true`.
 */
export function registerTool<Shape extends ZodRawShape>(
  server: McpServer,
  name: string,
  config: ToolConfig<Shape>,
  handler: (args: InferShape<Shape>) => Promise<ToolResult>,
): void {
  // The MCP SDK's overloads can't statically tie our handler's arg type to the
  // zod shape here, so the cast is confined to this single boundary.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const withHints = { ...config, annotations: explicitAnnotations(name, config.annotations) };
  server.registerTool(name, withHints as any, (async (args: any) => {
    try {
      return await handler(args ?? {});
    } catch (error) {
      return errorResult(error);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any);
}
