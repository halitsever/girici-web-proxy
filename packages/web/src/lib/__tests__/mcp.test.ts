import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeCommand, configJson, fetchMcp, mcpAddress, setMcp } from "../mcp";

afterEach(() => vi.unstubAllGlobals());

const ADDRESS = "https://proxy.example/_g/mcp";

describe("MCP settings", () => {
  it("makes and removes the token with the current password", async () => {
    const sent: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(init.body as string) });
      return Response.json({ createdAt: 1, token: "t" });
    });
    await expect(setMcp(true, "pw")).resolves.toEqual({ createdAt: 1, token: "t" });
    await setMcp(false, "pw");
    expect(sent).toEqual([
      { url: "/_g/admin/mcp", body: { enabled: true, currentPassword: "pw" } },
      { url: "/_g/admin/mcp", body: { enabled: false, currentPassword: "pw" } },
    ]);
  });

  it("explains failures", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
    await expect(setMcp(true, "x")).rejects.toThrow("The current password is wrong.");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    await expect(setMcp(true, "x")).rejects.toThrow("Could not change the MCP settings.");
    await expect(fetchMcp()).rejects.toThrow("Could not load the MCP settings.");
  });
});

describe("connection examples", () => {
  it("carry the address and the token, or a stand-in before there is one", () => {
    expect(mcpAddress("https://proxy.example")).toBe(ADDRESS);
    expect(claudeCommand(ADDRESS, "secret")).toBe(
      `claude mcp add --transport http girici ${ADDRESS} --header "Authorization: Bearer secret"`,
    );
    expect(claudeCommand(ADDRESS)).toContain("Bearer TOKEN");
    expect(JSON.parse(configJson(ADDRESS, "secret"))).toEqual({
      mcpServers: { girici: { url: ADDRESS, headers: { Authorization: "Bearer secret" } } },
    });
  });
});
