import { pipeline, type Readable, type Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { RelayErrorCode } from "@girici/engine/shared";
import { request, type Dispatcher } from "undici";
import { ByteCounter } from "../http/relay-observer.ts";
import type { HostBlocklist } from "../upstream/blocklist.ts";
import { RelayRequestError, relayErrorFor } from "../upstream/errors.ts";
import { validateTarget } from "../upstream/ssrf.ts";
import { pageText } from "./page-text.ts";

/** Counted after decompression, so a small answer that unpacks to gigabytes stops here too. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 30_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const HTML = /^(?:text\/html|application\/xhtml\+xml)$/;
const TEXT = /^text\/|[/+](?:json|xml|javascript|ecmascript|yaml|x-ndjson)$/;

export interface OpenPageOptions {
  agent: Dispatcher;
  allowedTestHosts: ReadonlySet<string>;
  blocklist?: HostBlocklist;
  siteDomain?: string;
}

export interface OpenPageRequest {
  url: URL;
  /** Girici's own Host header, which the page tool never opens. */
  selfHost?: string;
  signal?: AbortSignal;
  count?: (bytes: number) => void;
}

export interface OpenedPage {
  url: string;
  status: number;
  contentType: string;
  title: string;
  /** Null for images, archives and other files that are no text. */
  text: string | null;
  /** True when the page was longer than MAX_PAGE_BYTES and only its beginning was read. */
  cut: boolean;
}

export class OpenPageError extends Error {
  readonly code: RelayErrorCode | "redirects";

  constructor(code: RelayErrorCode | "redirects", options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}

/** Opens a page the way the relay does: every hop passes the blocklist and the SSRF guard, and no cookie is sent. */
export async function openPage(input: OpenPageRequest, options: OpenPageOptions): Promise<OpenedPage> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  try {
    let url = input.url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (options.blocklist?.isBlocked(url.hostname)) throw new RelayRequestError("blocked", 403);
      validateTarget(url, {
        allowedTestHosts: options.allowedTestHosts,
        selfHost: input.selfHost,
        siteDomain: options.siteDomain,
      });
      const answer = await request(url, {
        dispatcher: options.agent,
        method: "GET",
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; Girici)",
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
          "accept-encoding": "gzip, deflate, br",
        },
        signal,
      });
      const location = header(answer.headers.location);
      const next = REDIRECTS.has(answer.statusCode) && location ? URL.parse(location, url) : null;
      if (!next) return await readPage(url, answer, input.count);
      discard(answer.body);
      url = next;
    }
    throw new OpenPageError("redirects");
  } catch (error) {
    if (error instanceof OpenPageError) throw error;
    throw new OpenPageError(timeout.aborted ? "timeout" : relayErrorFor(error).code, { cause: error });
  }
}

async function readPage(
  url: URL,
  answer: Dispatcher.ResponseData,
  count: OpenPageRequest["count"],
): Promise<OpenedPage> {
  const rawType = header(answer.headers["content-type"]) ?? "";
  const contentType = rawType.split(";")[0]!.trim().toLowerCase();
  const page = { url: url.href, status: answer.statusCode, contentType, title: "", cut: false };
  if (contentType && !HTML.test(contentType) && !TEXT.test(contentType)) {
    discard(answer.body);
    return { ...page, text: null };
  }
  const { bytes, cut } = await readBody(answer, count);
  const source = decodeText(bytes, rawType);
  // A server that names no type mostly sends a page.
  const isHtml = contentType ? HTML.test(contentType) : /^\s*</.test(source);
  return { ...page, cut, ...(isHtml ? pageText(source, url) : { text: source }) };
}

async function readBody(
  answer: Dispatcher.ResponseData,
  count: OpenPageRequest["count"],
): Promise<{ bytes: Buffer; cut: boolean }> {
  const counter = new ByteCounter((bytes) => {
    count?.(bytes);
    return true;
  });
  const decoder = decoderFor(header(answer.headers["content-encoding"]));
  // Errors reach the loop below through the last stream, and leaving the loop early closes the others.
  const done = () => {};
  const stream: Readable = decoder
    ? pipeline(answer.body, counter, decoder, done)
    : pipeline(answer.body, counter, done);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > MAX_PAGE_BYTES) return { bytes: Buffer.concat(chunks).subarray(0, MAX_PAGE_BYTES), cut: true };
  }
  return { bytes: Buffer.concat(chunks), cut: false };
}

function decoderFor(encoding: string | undefined): Transform | null {
  switch (encoding?.trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return createGunzip();
    case "deflate":
      return createInflate();
    case "br":
      return createBrotliDecompress();
    default:
      return null;
  }
}

/** The header's charset wins over the page's own, as in browsers. */
function decodeText(bytes: Buffer, contentType: string): string {
  const named =
    /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]{0,200}?charset\s*=\s*["']?([\w.:-]+)/i.exec(bytes.subarray(0, 1024).toString("latin1"))?.[1];
  try {
    return new TextDecoder(named ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** The rest of the body is not wanted; destroying it raises an error nobody needs to hear. */
function discard(body: Readable): void {
  body.on("error", () => {});
  body.destroy();
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
