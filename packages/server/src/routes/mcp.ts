import { MCP_PATH, type RelayErrorCode } from "@girici/engine/shared";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import type { AuthStore } from "../auth/store.ts";
import { clientKey } from "../http/client-ip.ts";
import { isOwnHost } from "../http/origin.ts";
import type { RelayObserver } from "../http/relay-observer.ts";
import type { OpenPageOptions } from "../mcp/open-page.ts";
import { INSTRUCTIONS, runTool, TOOLS } from "../mcp/tools.ts";

/** This version says itself on every request; the ones before it begin with `initialize`. */
const MODERN = "2026-07-28";
const EARLIER = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const VERSIONS: readonly string[] = [MODERN, ...EARLIER];
const META = "io.modelcontextprotocol";
const LIST_KEPT_MS = 60 * 60_000;
/** Pages held in memory at once, 2 MB each at most. */
const MAX_OPEN = 8;

const CODES = {
  parse: -32700,
  request: -32600,
  method: -32601,
  params: -32602,
  internal: -32603,
  header: -32020,
  version: -32022,
  busy: -32000,
} as const;

type Id = string | number;
type Fields = Record<string, unknown>;

interface Message {
  id?: Id;
  method: string;
  params: Fields;
}

/** A refusal of the protocol itself; what a tool could not do is an ordinary answer. */
class Refusal extends Error {
  readonly status: number;
  readonly code: number;
  readonly data?: unknown;

  constructor(status: number, code: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export interface McpRouterOptions extends OpenPageOptions {
  store: AuthStore;
  observer: RelayObserver;
}

/**
 * The Model Context Protocol server for AI assistants. It keeps no sessions and sends no events, so every message is
 * one POST with one JSON answer. It is off until the admin makes a token, and takes nothing but that token.
 */
export function mcpRouter({ store, observer, ...pages }: McpRouterOptions): Router {
  const router = Router({ caseSensitive: true, strict: true });
  let open = 0;

  const callTool = async (req: Request, res: Response, name: string, input: Fields) => {
    if (open >= MAX_OPEN) throw new Refusal(429, CODES.busy, "Too many pages are opening at once, try again shortly");
    const key = clientKey(req.ip ?? "?");
    const left = new AbortController();
    res.once("close", () => left.abort());
    open++;
    try {
      return await runTool(name, input, {
        options: pages,
        selfHost: req.get("host"),
        signal: left.signal,
        count: (bytes) => observer.bytes(key, bytes, "down"),
        answered: (code: RelayErrorCode | null) => observer.answered("http", code),
      });
    } finally {
      open--;
    }
  };

  router.all(
    MCP_PATH,
    (req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      // Assistants send no Origin; a web page that got hold of the token still has no business here.
      const origin = req.get("origin");
      if (origin !== undefined && !isOwnHost(origin, req.get("host"))) {
        refuse(res, null, new Refusal(403, CODES.request, "Requests from other sites' pages are not answered"));
        return;
      }
      const token = /^Bearer +(\S+) *$/i.exec(req.get("authorization") ?? "")?.[1];
      if (token === undefined || !store.checkMcpToken(token)) {
        res.setHeader("WWW-Authenticate", "Bearer");
        refuse(res, null, new Refusal(401, CODES.request, "Send the token from Girici's MCP page as a Bearer token"));
        return;
      }
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        refuse(res, null, new Refusal(405, CODES.request, "Send messages with POST"));
        return;
      }
      next();
    },
    express.text({ type: () => true, limit: "64kb" }),
    async (req: Request, res: Response, next: NextFunction) => {
      let id: Id | null = null;
      try {
        const message = readMessage(req.body);
        // Notifications, and answers to questions this server never asks, need no reply.
        if (!message || message.id === undefined) {
          res.status(202).end();
          return;
        }
        id = message.id;
        const result = await answer(message, req, (name, input) => callTool(req, res, name, input));
        res.json({ jsonrpc: "2.0", id, result });
      } catch (error) {
        if (error instanceof Refusal) refuse(res, id, error);
        else next(error);
      }
    },
  );
  return router;
}

function refuse(res: Response, id: Id | null, { status, code, message, data }: Refusal): void {
  res.status(status).json({ jsonrpc: "2.0", id, error: { code, message, data } });
}

function readMessage(body: unknown): Message | null {
  let value: unknown;
  try {
    value = JSON.parse(typeof body === "string" ? body : "");
  } catch {
    throw new Refusal(400, CODES.parse, "The message is not JSON");
  }
  if (!isFields(value) || value.jsonrpc !== "2.0") {
    throw new Refusal(400, CODES.request, "Send one JSON-RPC 2.0 message at a time");
  }
  const { id, method, params } = value;
  if (method === undefined && ("result" in value || "error" in value)) return null;
  if (typeof method !== "string" || (id !== undefined && typeof id !== "string" && typeof id !== "number")) {
    throw new Refusal(400, CODES.request, "The message has no method or no valid id");
  }
  if (params !== undefined && !isFields(params)) {
    throw new Refusal(400, CODES.params, "The parameters have to be an object");
  }
  return { id, method, params: params ?? {} };
}

async function answer(
  message: Message,
  req: Request,
  callTool: (name: string, input: Fields) => ReturnType<typeof runTool>,
): Promise<Fields> {
  const { method, params } = message;
  if (method === "initialize") {
    // A client that wants a version unknown here is told the newest of the older ones, and decides for itself.
    const version = EARLIER.find((known) => known === params.protocolVersion) ?? EARLIER[0];
    return {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: serverInfo(),
      instructions: INSTRUCTIONS,
    };
  }
  const modern = readVersion(message, req) === MODERN;
  const complete = (result: object): Fields =>
    modern ? { resultType: "complete", ...result, _meta: { [`${META}/serverInfo`]: serverInfo() } } : { ...result };
  const kept = modern ? { ttlMs: LIST_KEPT_MS, cacheScope: "private" } : {};

  if (method === "server/discover" && modern) {
    return complete({
      supportedVersions: VERSIONS,
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
      ...kept,
    });
  }
  if (method === "ping" && !modern) return {};
  if (method === "tools/list") return complete({ tools: TOOLS, ...kept });
  if (method === "tools/call") {
    const { name, arguments: input = {} } = params;
    if (typeof name !== "string" || !isFields(input)) {
      throw new Refusal(400, CODES.params, "Name a tool and give its arguments as an object");
    }
    const result = await callTool(name, input);
    if (!result) throw new Refusal(modern ? 400 : 200, CODES.params, `Unknown tool: ${name.slice(0, 100)}`);
    return complete(result);
  }
  throw new Refusal(modern ? 404 : 200, CODES.method, `Unknown method: ${method.slice(0, 100)}`);
}

/** The newest version names itself in the message and in the headers, and the two have to agree. */
function readVersion({ method, params }: Message, req: Request): string {
  const meta = isFields(params._meta) ? params._meta : {};
  const said = meta[`${META}/protocolVersion`];
  const wanted = typeof said === "string" ? said : req.get("mcp-protocol-version");
  if (wanted !== undefined && !VERSIONS.includes(wanted)) {
    throw new Refusal(400, CODES.version, "This version of the protocol is not supported", {
      supported: VERSIONS,
      requested: wanted.slice(0, 40),
    });
  }
  if (wanted !== MODERN) return wanted ?? EARLIER[0];
  if (typeof said !== "string" || !isFields(meta[`${META}/clientCapabilities`])) {
    throw new Refusal(400, CODES.params, `Give ${META}/protocolVersion and ${META}/clientCapabilities in _meta`);
  }
  const expected: Array<[string, unknown]> = [
    ["MCP-Protocol-Version", said],
    ["Mcp-Method", method],
  ];
  if (method === "tools/call") expected.push(["Mcp-Name", params.name]);
  for (const [name, value] of expected) {
    if (headerText(req.get(name)) !== value) {
      throw new Refusal(400, CODES.header, `Header mismatch: ${name} does not say what the message does`);
    }
  }
  return said;
}

/** A value that does not fit a header comes as `=?base64?...?=`. */
function headerText(value: string | undefined): string | undefined {
  const encoded = value === undefined ? undefined : /^=\?base64\?(.*)\?=$/.exec(value)?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, "base64").toString("utf8");
}

function serverInfo() {
  return { name: "girici", title: "Girici", version: process.env.GIRICI_VERSION ?? "dev" };
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
