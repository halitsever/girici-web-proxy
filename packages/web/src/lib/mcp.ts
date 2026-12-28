import { MCP_PATH } from "@girici/engine/shared";
import { writeError } from "./auth";
import { t } from "./i18n";

/** What /_g/admin/mcp returns; the server's McpState. */
export interface McpState {
  /** Null while the MCP server is off. */
  createdAt: number | null;
  /** Only in the answer that made it. */
  token?: string;
}

/** Stands in for the token in the examples until one is made. */
const PLACEHOLDER = "TOKEN";

export async function fetchMcp(): Promise<McpState> {
  const res = await fetch("/_g/admin/mcp", { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(t("error.mcpLoad"));
  return res.json() as Promise<McpState>;
}

/** On makes a new token, which ends the old one; off removes it. */
export async function setMcp(enabled: boolean, currentPassword: string): Promise<McpState> {
  const res = await fetch("/_g/admin/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ enabled, currentPassword }),
  });
  if (!res.ok) throw writeError(res.status, t("error.mcpSave"));
  return res.json() as Promise<McpState>;
}

export function mcpAddress(origin: string): string {
  return origin + MCP_PATH;
}

export function claudeCommand(address: string, token = PLACEHOLDER): string {
  return `claude mcp add --transport http girici ${address} --header "Authorization: Bearer ${token}"`;
}

/** The mcpServers entry that Cursor and many other apps read. */
export function configJson(address: string, token = PLACEHOLDER): string {
  const girici = { url: address, headers: { Authorization: `Bearer ${token}` } };
  return JSON.stringify({ mcpServers: { girici } }, null, 2);
}
