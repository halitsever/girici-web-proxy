import type { RequestListener } from "node:http";
import { gzipSync } from "node:zlib";
import { parseSiteDomain } from "@girici/engine/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RelayObserver } from "../src/http/relay-observer.ts";
import { MAX_PAGE_BYTES } from "../src/mcp/open-page.ts";
import { deriveSiteKeys } from "../src/sites/keys.ts";
import { createUpstreamAgent } from "../src/upstream/agent.ts";
import { HostBlocklist } from "../src/upstream/blocklist.ts";
import { startSiteApp, type SiteApp } from "./helpers/site-app.ts";
import { startUpstream } from "./helpers/upstream.ts";

const HOST = "girici.example";
const META = "io.modelcontextprotocol";

let app: SiteApp;
let token: string;
let upstream: Awaited<ReturnType<typeof startUpstream>>;
let agent: ReturnType<typeof createUpstreamAgent>;
let handler: RequestListener;
let answers: Array<string | null>;
let bytesDown: number;
const blocklist = new HostBlocklist(["blocked.test"], []);

beforeEach(async () => {
  answers = [];
  bytesDown = 0;
  handler = (_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<title>Hi</title><h1>Hello</h1><p>World</p>");
  };
  upstream = await startUpstream((req, res) => handler(req, res));
  const mapped = { host: "127.0.0.1", port: upstream.port };
  const testUpstreams = new Map([
    ["site.test", mapped],
    ["blocked.test", mapped],
  ]);
  agent = createUpstreamAgent({ testUpstreams });
  const observer: RelayObserver = {
    bytes: (_key, count) => (bytesDown += count),
    answered: (_kind, code) => answers.push(code),
    socketClosed: () => {},
  };
  app = await startSiteApp(null, {
    observer,
    relay: { agent, allowedTestHosts: new Set(testUpstreams.keys()), maxRequestBody: 1024, blocklist },
  });
  token = app.store.createMcpToken();
});

afterEach(async () => {
  await app.close();
  await agent.close();
  await upstream.close();
});

type Headers = Record<string, string>;

function send(body: unknown, headers: Headers = {}, options: { method?: string; host?: string } = {}) {
  return app.send("/_g/mcp", {
    host: options.host ?? HOST,
    method: options.method ?? "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function rpc(method: string, params?: unknown, headers?: Headers) {
  const res = await send({ jsonrpc: "2.0", id: 1, method, params }, headers);
  return { status: res.status, body: JSON.parse(await res.text()) };
}

async function open(args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const { status, body } = await rpc("tools/call", { name: "open_page", arguments: args });
  expect(status).toBe(200);
  return { text: body.result.content[0].text, isError: body.result.isError };
}

describe("access", () => {
  it("answers only with the token, on public instances too", async () => {
    expect(app.store.publicAccess()).toBe(true);
    for (const authorization of ["", "Bearer wrong", `Basic ${token}`, `Bearer ${token}x`]) {
      const res = await send({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization });
      expect(res.status, authorization).toBe(401);
      expect(res.headers["www-authenticate"]).toBe("Bearer");
      expect(await res.text()).not.toContain("open_page");
    }
    expect((await rpc("tools/list")).status).toBe(200);
  });

  it("stops answering a token that was replaced or removed", async () => {
    const old = token;
    token = app.store.createMcpToken();
    expect((await rpc("ping")).status).toBe(200);
    expect((await send({}, { authorization: `Bearer ${old}` })).status).toBe(401);
    app.store.removeMcpToken();
    expect((await rpc("ping")).status).toBe(401);
  });

  it("refuses pages of other sites, even with the token", async () => {
    expect((await rpc("ping", undefined, { origin: "https://evil.example" })).status).toBe(403);
    expect((await rpc("ping", undefined, { origin: `https://${HOST}` })).status).toBe(200);
  });

  it("takes POST at the exact path only", async () => {
    const res = await send("", {}, { method: "GET" });
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe("POST");
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.send("/_g/mcp/", { host: HOST, method: "POST", headers, body: "{}" })).status).toBe(404);
  });

  it("answers on the root of subdomain mode and on no site host", async () => {
    const domain = parseSiteDomain("proxy.test")!;
    const sites = await startSiteApp({ domain, keys: deriveSiteKeys("s".repeat(32)) });
    try {
      const authorization = `Bearer ${sites.store.createMcpToken()}`;
      const ask = (host: string) =>
        sites.send("/_g/mcp", {
          host,
          method: "POST",
          headers: { authorization },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
      expect((await ask("proxy.test")).status).toBe(200);
      expect((await ask("other.example")).status).toBe(404);
      expect((await ask("aaaaaaaaaaaaaaaaaaaaaaaaaa.proxy.test")).status).not.toBe(200);
    } finally {
      await sites.close();
    }
  });
});

describe("protocol", () => {
  it("begins with a version both sides know", async () => {
    const known = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {} });
    expect(known.body.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    expect(known.body.result.serverInfo.name).toBe("girici");
    const unknown = await rpc("initialize", { protocolVersion: "1999-01-01" });
    expect(unknown.body.result.protocolVersion).toBe("2025-11-25");
  });

  it("takes notifications without an answer", async () => {
    const res = await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("lists the page tool", async () => {
    const { body } = await rpc("tools/list", {}, { "mcp-protocol-version": "2025-11-25" });
    expect(body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["open_page"]);
    expect(body.result.resultType).toBeUndefined();
  });

  it("speaks the stateless version, whose headers must match the message", async () => {
    const _meta = { [`${META}/protocolVersion`]: "2026-07-28", [`${META}/clientCapabilities`]: {} };
    const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" };
    const found = await rpc("server/discover", { _meta }, headers);
    expect(found.body.result).toMatchObject({ resultType: "complete", capabilities: { tools: {} } });
    expect(found.body.result.supportedVersions).toContain("2026-07-28");
    const mismatch = await rpc("tools/list", { _meta }, headers);
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe(-32020);
    const call = await rpc(
      "tools/call",
      { _meta, name: "open_page", arguments: { url: "http://site.test/" } },
      { ...headers, "mcp-method": "tools/call", "mcp-name": "open_page" },
    );
    expect(call.body.result.content[0].text).toContain("# Hello");
  });

  it("refuses what it cannot read", async () => {
    expect((await send("{")).status).toBe(400);
    expect((await send([])).status).toBe(400);
    expect((await send("x".repeat(70_000))).status).toBe(413);
    expect((await rpc("tools/list", {}, { "mcp-protocol-version": "1.0" })).body.error.code).toBe(-32022);
    expect((await rpc("resources/list")).body.error.code).toBe(-32601);
    expect((await rpc("tools/call", { name: "nope" })).body.error.code).toBe(-32602);
  });
});

describe("open_page", () => {
  it("returns a page's text and counts it as relay traffic", async () => {
    let cookie: string | undefined;
    handler = (req, res) => {
      cookie = req.headers.cookie;
      res.setHeader("content-type", "text/html");
      res.end("<title>Hi</title><h1>Hello</h1><p>World</p>");
    };
    const page = await open({ url: "http://site.test/a" });
    expect(page.text).toBe("Address: http://site.test/a\nStatus: 200\nTitle: Hi\n\n# Hello\n\nWorld");
    expect(cookie).toBeUndefined();
    expect(answers).toEqual([null]);
    expect(bytesDown).toBeGreaterThan(20);
  });

  it("returns long pages in parts", async () => {
    handler = (_req, res) => void res.setHeader("content-type", "text/plain").end("abcdefghij");
    const first = await open({ url: "http://site.test/", length: 4 });
    expect(first.text).toContain("Characters 0 to 4 of 10. For the next part, ask again with start 4.\n\nabcd");
    const last = await open({ url: "http://site.test/", start: 8, length: 4 });
    expect(last.text).toMatch(/Characters 8 to 10 of 10\.\n\nij$/);
  });

  it("unpacks compressed pages and stops at the size limit", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      res.end(gzipSync(Buffer.alloc(MAX_PAGE_BYTES * 20, "a")));
    };
    const page = await open({ url: "http://site.test/", length: 10 });
    expect(page.text).toContain(`Characters 0 to 10 of ${MAX_PAGE_BYTES}.`);
    expect(page.text).toContain("only its beginning was read");
  });

  it("reads the page's own encoding", async () => {
    handler = (_req, res) => {
      res.setHeader("content-type", "text/html; charset=iso-8859-9");
      res.end(Buffer.from([0xfe, 0x69, 0xfe, 0x65]));
    };
    expect((await open({ url: "http://site.test/" })).text).toMatch(/şişe$/);
  });

  it("names a file that is no text instead of returning it", async () => {
    handler = (_req, res) => void res.setHeader("content-type", "image/png").end("binary");
    expect((await open({ url: "http://site.test/i.png" })).text).toContain("a file of type image/png");
  });

  it("follows redirects and gives the last address", async () => {
    handler = (req, res) => {
      if (req.url === "/a") res.writeHead(302, { location: "/b" }).end();
      else res.setHeader("content-type", "text/plain").end("there");
    };
    expect((await open({ url: "http://site.test/a" })).text).toContain("Address: http://site.test/b");
    handler = (_req, res) => void res.writeHead(302, { location: "/loop" }).end();
    expect(await open({ url: "http://site.test/a" })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/too many times/),
    });
  });

  it("keeps blocked sites and private addresses closed, also behind a redirect", async () => {
    expect(await open({ url: "http://blocked.test/" })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/blocked/),
    });
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/", "http://localhost/", "http://site.test:22/"]) {
      expect(await open({ url }), url).toMatchObject({
        isError: true,
        text: expect.stringMatching(/only public addresses/),
      });
    }
    expect(await open({ url: `http://${HOST}/` })).toMatchObject({ isError: true });
    expect(upstream.requestCount()).toBe(0);
    for (const location of ["http://169.254.169.254/latest", "http://blocked.test/"]) {
      handler = (_req, res) => void res.writeHead(302, { location }).end();
      expect(await open({ url: "http://site.test/" }), location).toMatchObject({ isError: true });
    }
    expect(upstream.requestCount()).toBe(2);
    expect(answers).toEqual(expect.arrayContaining(["blocked", "ssrf_blocked"]));
  });

  it("explains arguments it cannot use", async () => {
    for (const args of [
      {},
      { url: "site.test" },
      { url: "file:///etc/passwd" },
      { url: "http://a:b@site.test/" },
      { url: "http://site.test/", start: -1 },
      { url: "http://site.test/", length: "5" },
    ])
      expect(await open(args), JSON.stringify(args)).toMatchObject({ isError: true });
    expect(upstream.requestCount()).toBe(0);
  });

  it("gives up on a site that hangs up halfway", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "content-length": "1000" });
      res.write(gzipSync("part").subarray(0, 10), () => res.destroy());
    };
    expect(await open({ url: "http://site.test/" })).toMatchObject({ isError: true });
  });
});
