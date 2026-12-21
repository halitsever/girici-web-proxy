import { describe, expect, it } from "vitest";
import { STANDALONE_SHIM } from "../src/rewrite/js.ts";
import type { ClientConfig, SiteContext } from "../src/shared/protocol.ts";
import { MasterSealer } from "../src/shared/sealed-address.ts";
import { SANDBOX_CSP } from "../src/sw/error-page.ts";
import { buildPageResponse, type PageContext } from "../src/sw/page-response.ts";
import type { TransportResult } from "../src/sw/transport.ts";

const origin = "http://127.0.0.1:41000";

function upstream(headers: Array<[string, string]>, body: BodyInit | null = "body", status = 200): TransportResult {
  return {
    ok: true,
    response: { status, headers, setCookies: [], body: body === null ? null : new Response(body).body },
  };
}

function context(overrides: Partial<PageContext> = {}): PageContext {
  return {
    target: new URL("https://site-a.test/dir/page"),
    origin,
    destination: "",
    navigation: false,
    clientScript: "/_g/client.test.js",
    cookies: async () => [],
    ...overrides,
  };
}

describe("buildPageResponse", () => {
  it("refuses to serve a page when its runtime cannot be verified", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "text/html"]], "<p>x</p>"),
      context({ navigation: true, destination: "document", runtimeAvailable: async () => false }),
    );
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("could not verify its page script");
  });

  it("serves an untyped navigation inert", async () => {
    const res = await buildPageResponse(
      upstream([["content-security-policy", "default-src *"]], "<script>x()</script>"),
      context({ navigation: true, destination: "iframe" }),
    );
    expect(res.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves an untyped or invalid-typed navigation as plain text", async () => {
    for (const headers of [[], [["content-type", "foo"]], [["content-type", "text/"]]] as Array<
      Array<[string, string]>
    >) {
      const res = await buildPageResponse(upstream(headers), context({ navigation: true, destination: "document" }));
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    }
  });

  it("rewrites an untyped navigation whose body starts as HTML", async () => {
    for (const body of ["<!DOCTYPE html><p>x</p>", "\uFEFF\n  <html><p>x</p></html>"]) {
      const res = await buildPageResponse(upstream([], body), context({ navigation: true, destination: "document" }));
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("content-security-policy")).toBeNull();
      expect(await res.text()).toContain("/_g/client.test.js");
    }
  });

  it("keeps an untyped navigation that is not HTML as sandboxed text", async () => {
    const res = await buildPageResponse(
      upstream([["content-length", "15"]], "hello <html> x."),
      context({ navigation: true, destination: "document" }),
    );
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
    expect(res.headers.get("content-length")).toBe("15");
    expect(await res.text()).toBe("hello <html> x.");
  });

  it("starts an untyped download before its last byte arrives", async () => {
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        more = controller;
        controller.enqueue(new Uint8Array(2000).fill(120));
      },
    });
    const result: TransportResult = { ok: true, response: { status: 200, headers: [], setCookies: [], body } };
    const res = await buildPageResponse(result, context({ navigation: true, destination: "document" }));
    expect(res.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
    more.enqueue(new Uint8Array([121]));
    more.close();
    const text = await res.text();
    expect(text.length).toBe(2001);
    expect(text.endsWith("xy")).toBe(true);
  });

  it("leaves an untyped subresource that looks like HTML untouched", async () => {
    const res = await buildPageResponse(upstream([], "<html><p>x</p>"), context({ destination: "" }));
    expect(await res.text()).toBe("<html><p>x</p>");
  });

  it("keeps the charset of a sandboxed text navigation", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "text/plain; charset=windows-1251; foo=bar"]]),
      context({ navigation: true, destination: "document" }),
    );
    expect(res.headers.get("content-type")).toBe("text/plain; charset=windows-1251");
    expect(res.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
  });

  it("serves a comma-joined html type as rewritten html", async () => {
    const res = await buildPageResponse(
      upstream(
        [
          ["content-type", "video/mp4"],
          ["content-type", "text/html"],
        ],
        "<p>x</p>",
      ),
      context({ navigation: true, destination: "document" }),
    );
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it("sends an exempt navigation with only the type that exempted it", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", 'text/html; x="a, video/mp4; "']]),
      context({ navigation: true, destination: "document" }),
    );
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it("sends a sandboxed navigation with the single parsed type", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "text/plain; charset=x, text/xml"]]),
      context({ navigation: true, destination: "document" }),
    );
    expect(res.headers.get("content-type")).toBe("text/xml");
    expect(res.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
  });

  it("leaves subresources and media without a sandbox", async () => {
    const image = await buildPageResponse(
      upstream([["content-type", "image/svg+xml"]]),
      context({ destination: "image" }),
    );
    expect(image.headers.get("content-security-policy")).toBeNull();
    const video = await buildPageResponse(
      upstream([["content-type", "video/mp4"]]),
      context({ navigation: true, destination: "document" }),
    );
    expect(video.headers.get("content-security-policy")).toBeNull();
  });

  it("gives SVG and XHTML documents the runtime and keeps their type", async () => {
    const svg =
      '<?xml version="1.0" encoding="windows-1254"?><svg xmlns="http://www.w3.org/2000/svg"><a href="/x"/></svg>';
    for (const [type, destination] of [
      ["image/svg+xml", "document"],
      ["image/svg+xml", "object"],
      ["application/xhtml+xml", "iframe"],
    ] as const) {
      const res = await buildPageResponse(
        upstream([["content-type", type]], svg),
        context({ navigation: destination !== "object", destination }),
      );
      expect(res.headers.get("content-type")).toBe(`${type}; charset=utf-8`);
      expect(res.headers.get("content-security-policy")).toBeNull();
      const text = await res.text();
      expect(text).toContain('encoding="UTF-8"');
      expect(text).toContain(
        '<svg xmlns="http://www.w3.org/2000/svg"><script xmlns="http://www.w3.org/1999/xhtml" src=',
      );
      expect(text).toContain('<a href="/~/https/site-a.test/x"/>');
    }
  });

  it("keeps an SVG image, plain XML and a rootless SVG document inert", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>';
    const image = await buildPageResponse(
      upstream([["content-type", "image/svg+xml"]], svg),
      context({ destination: "image" }),
    );
    expect(await image.text()).toBe(svg);
    const nav = context({ navigation: true, destination: "document" });
    const xml = await buildPageResponse(upstream([["content-type", "text/xml"]], svg), nav);
    expect(xml.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
    expect(await xml.text()).toBe(svg);
    const broken = await buildPageResponse(upstream([["content-type", "image/svg+xml"]], "not xml"), nav);
    expect(broken.headers.get("content-security-policy")).toBe(SANDBOX_CSP);
    expect(broken.headers.get("content-type")).toBe("image/svg+xml");
    expect(await broken.text()).toBe("not xml");
  });

  it("refuses an SVG document when its runtime cannot be verified", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "image/svg+xml"]], "<svg/>"),
      context({ navigation: true, destination: "document", runtimeAvailable: async () => false }),
    );
    expect(res.status).toBe(503);
  });

  it("injects an absolute runtime URL and the page's site", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "text/html"]], "<p>x</p>"),
      context({ navigation: true, destination: "document", target: new URL("https://www.site-a.test/p") }),
    );
    const html = await res.text();
    expect(html).toContain(`<script src="${origin}/_g/client.test.js"`);
    expect(html).toContain("&quot;site&quot;:&quot;https://site-a.test&quot;");
  });

  it("rebuilds the upstream response from the envelope", async () => {
    const res = await buildPageResponse(
      upstream(
        [
          ["content-type", "text/plain"],
          ["content-encoding", "gzip"],
          ["content-length", "4"],
          ["x-custom", "1"],
        ],
        "body",
        404,
      ),
      context(),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("x-custom")).toBe("1");
    expect(res.headers.has("content-encoding")).toBe(false);
    expect(res.headers.has("content-length")).toBe(false);
    expect(await res.text()).toBe("body");
  });

  it("keeps content-length on an identity (non-encoded, non-rewritten) response", async () => {
    const res = await buildPageResponse(
      upstream([
        ["content-type", "video/mp4"],
        ["content-length", "100"],
      ]),
      context({ destination: "video" }),
    );
    expect(res.headers.get("content-length")).toBe("100");
  });

  it("drops content-length when the body was decompressed", async () => {
    const res = await buildPageResponse(
      upstream([
        ["content-type", "video/mp4"],
        ["content-encoding", "gzip"],
        ["content-length", "100"],
      ]),
      context({ destination: "video" }),
    );
    expect(res.headers.has("content-length")).toBe(false);
  });

  it("drops content-length when the body is rewritten", async () => {
    const res = await buildPageResponse(
      upstream([
        ["content-type", "text/javascript"],
        ["content-length", "100"],
      ]),
      context({ destination: "script" }),
    );
    expect(res.headers.has("content-length")).toBe(false);
  });

  it("maps a same-host redirect into the proxy", async () => {
    const res = await buildPageResponse(
      upstream([["location", "/next?x=1"]], null, 302),
      context({ target: new URL("https://site-a.test/a/b"), navigation: true, destination: "document" }),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${origin}/~/https/site-a.test/next?x=1`);
  });

  it("maps a cross-host redirect", async () => {
    const res = await buildPageResponse(
      upstream([["location", "https://www.site-a.test/"]], null, 301),
      context({ target: new URL("http://site-a.test/"), navigation: true, destination: "document" }),
    );
    expect(res.headers.get("location")).toBe(`${origin}/~/https/www.site-a.test/`);
  });

  it("keeps non-web redirects, null bodies and the status range", async () => {
    const mail = await buildPageResponse(
      upstream([["location", "mailto:a@b.c"]], null, 302),
      context({ navigation: true, destination: "document" }),
    );
    expect(mail.headers.get("location")).toBe("mailto:a@b.c");
    const empty = await buildPageResponse(upstream([["content-type", "text/html"]], null, 204), context());
    expect(empty.body).toBeNull();
    const odd = await buildPageResponse(upstream([], "body", 999), context());
    expect(odd.type).toBe("error");
  });

  it("shows an error page for navigations and fails subresources", async () => {
    const blocked: TransportResult = { ok: false, code: "ssrf_blocked", status: 403 };
    const nav = await buildPageResponse(
      blocked,
      context({ target: new URL("http://10.0.0.1/"), navigation: true, destination: "document" }),
    );
    expect(nav.status).toBe(403);
    expect(nav.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(nav.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(await nav.text()).toContain("does not open local or private network addresses");
    expect((await buildPageResponse(blocked, context({ target: new URL("http://10.0.0.1/") }))).type).toBe("error");
  });

  it("redirects a navigation to login on an auth error and fails subresources", async () => {
    const unauth: TransportResult = { ok: false, code: "auth", status: 401 };
    const nav = await buildPageResponse(
      unauth,
      context({ target: new URL("https://site-a.test/dir/page"), navigation: true, destination: "document" }),
    );
    expect(nav.status).toBe(303);
    expect(nav.headers.get("location")).toBe(
      `${origin}/_g/login?next=${encodeURIComponent("https://site-a.test/dir/page")}`,
    );
    expect((await buildPageResponse(unauth, context())).type).toBe("error");
  });

  it("sends a top-level load the server wants checked to the challenge page, and a frame to an inert page", async () => {
    const challenged: TransportResult = { ok: false, code: "challenge", status: 403 };
    const nav = await buildPageResponse(challenged, context({ navigation: true, destination: "document" }));
    expect(nav.status).toBe(303);
    expect(nav.headers.get("location")).toBe(
      `${origin}/_g/challenge?next=${encodeURIComponent("https://site-a.test/dir/page")}`,
    );
    const frame = await buildPageResponse(challenged, context({ navigation: true, destination: "iframe" }));
    expect(frame.status).toBe(403);
    expect(frame.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(await frame.text()).toContain("check this browser before it opens site-a.test");
    expect((await buildPageResponse(challenged, context())).type).toBe("error");
  });

  it("sends a sealed load to the challenge page with its sealed address", async () => {
    const nav = await buildPageResponse(
      { ok: false, code: "challenge", status: 403 },
      context({ navigation: true, destination: "document", address: () => "/~/x/L.B" }),
    );
    expect(new URL(nav.headers.get("location")!).searchParams.get("next")).toBe("/~/x/L.B");
  });

  it("shows the quota page with the server's wait", async () => {
    const nav = await buildPageResponse(
      { ok: false, code: "quota", status: 429, retryAfter: 120 },
      context({ navigation: true, destination: "document" }),
    );
    expect(nav.status).toBe(429);
    expect(nav.headers.get("retry-after")).toBe("120");
    expect(await nav.text()).toContain("Try again in 2 minutes.");
  });

  it("passes a rate limit's wait on to its page", async () => {
    const nav = await buildPageResponse(
      { ok: false, code: "rate_limited", status: 429, retryAfter: 30 },
      context({ navigation: true, destination: "document" }),
    );
    expect(nav.status).toBe(429);
    expect(nav.headers.get("retry-after")).toBe("30");
  });

  it("rewrites documents and injects the client runtime", async () => {
    const res = await buildPageResponse(
      upstream(
        [["content-type", "text/html"]],
        '<!doctype html><head><title>t</title><a href="https://site-b.test/">b</a>',
      ),
      context({ destination: "document", navigation: true }),
    );
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe(
      '<!doctype html><head><script src="http://127.0.0.1:41000/_g/client.test.js" data-girici="{&quot;v&quot;:2,&quot;cookies&quot;:[],&quot;site&quot;:&quot;https://site-a.test&quot;}"></script><title>t</title><a href="/~/https/site-b.test/">b</a>',
    );
  });

  it("rewrites stylesheets and scripts by destination only", async () => {
    const css = await buildPageResponse(
      upstream([["content-type", "text/css"]], "a{background:url(/x.png)}"),
      context({ destination: "style" }),
    );
    expect(await css.text()).toBe('a{background:url("/~/https/site-a.test/x.png")}');
    const js = await buildPageResponse(
      upstream([["content-type", "application/javascript"]], "location.href"),
      context({ destination: "script" }),
    );
    expect(await js.text()).toBe(`${STANDALONE_SHIM}__g$.L(location).href\n//# sourceURL=https://site-a.test/dir/page`);
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    const data = await buildPageResponse(
      upstream([["content-type", "application/javascript"]], "location.href"),
      context(),
    );
    expect(await data.text()).toBe("location.href");
  });

  it("passes on a script too large to rewrite without waiting for its end", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x20);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++;
        controller.enqueue(chunk);
      },
    });
    const result: TransportResult = {
      ok: true,
      response: { status: 200, headers: [["content-type", "text/javascript"]], setCookies: [], body: endless },
    };
    const res = await buildPageResponse(result, context({ destination: "script" }));
    expect(res.headers.get("content-type")).toBe("text/javascript");
    expect(sent).toBeLessThan(30);
    await res.body?.cancel();
  });

  it("decodes the declared charset before rewriting", async () => {
    const bytes = new Uint8Array([0x54, 0xfc, 0x72, 0x6b, 0xe7, 0x65, 0x20, 0xf0, 0xfe, 0xfd]);
    const res = await buildPageResponse(
      upstream([["content-type", "text/html; charset=windows-1254"]], bytes),
      context({ destination: "document", navigation: true }),
    );
    expect(await res.text()).toContain("Türkçe ğşı");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("rewrites Refresh headers", async () => {
    const res = await buildPageResponse(
      upstream([
        ["content-type", "text/plain"],
        ["refresh", "0; url=https://site-b.test/x"],
      ]),
      context({ destination: "document", navigation: true }),
    );
    expect(res.headers.get("refresh")).toBe("0; url=http://127.0.0.1:41000/~/https/site-b.test/x");
  });

  it("drops a Refresh header that would load a blob document, which no bootstrap can cover here", async () => {
    const res = await buildPageResponse(
      upstream([
        ["content-type", "text/plain"],
        ["refresh", "0; url=blob:http://proxy.test/1"],
      ]),
      context({ destination: "document", navigation: true }),
    );
    expect(res.headers.has("refresh")).toBe(false);
  });

  it("serves no markup that loads a blob document", async () => {
    const res = await buildPageResponse(
      upstream(
        [["content-type", "text/html"]],
        '<meta http-equiv="refresh" content="0;url=blob:http://proxy.test/1"><iframe src="blob:http://proxy.test/2"></iframe>' +
          '<object data=" BLOB:http://proxy.test/3"></object><embed src="blob:http://proxy.test/4"><frame src="blob:x">',
      ),
      context({ destination: "document", navigation: true }),
    );
    const text = await res.text();
    expect(text).not.toMatch(/blob:/i);
    expect(text).toContain('<iframe src="about:blank">');
    expect(text).toContain('<meta http-equiv="refresh" content="">');
  });
});

describe("pages on sealed addresses", () => {
  const master = new MasterSealer(new Uint8Array(32).fill(3));
  const target = new URL("https://a.test/dir/page");

  it("gives a sealed page its origin's seal and absolute relative URLs", async () => {
    const res = await buildPageResponse(
      upstream(
        [["content-type", "text/html"]],
        '<img src="a.png"><a href="#t">t</a><iframe srcdoc="<p>x</p>"></iframe>',
      ),
      context({ target, navigation: true, destination: "document", seal: master.originSeal("https://a.test") }),
    );
    const text = await res.text();
    expect(text).toContain("&quot;seal&quot;:{&quot;origin&quot;:&quot;https://a.test&quot;");
    expect(text).toContain('src="/~/https/a.test/dir/a.png"');
    expect(text).toContain('href="#t"');
    const srcdoc = /srcdoc="([^"]*)"/.exec(text)?.[1] ?? "";
    expect(srcdoc).toContain("data-girici");
    expect(srcdoc).not.toContain("seal");
  });

  it("seals the target of an upstream redirect for a top-level load", async () => {
    const res = await buildPageResponse(
      upstream([["location", "/next"]], null, 302),
      context({ target, navigation: true, destination: "document", address: (url) => master.seal(url) }),
    );
    expect(res.headers.get("location")).toBe(origin + master.seal(new URL("https://a.test/next")));
  });

  it("sends the sign-in page a sealed next", async () => {
    const res = await buildPageResponse(
      { ok: false, code: "auth", status: 401 },
      context({ target, navigation: true, destination: "document", address: (url) => master.seal(url) }),
    );
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).searchParams.get("next")).toBe(master.seal(target));
  });
});

describe("pages on site hosts", () => {
  const own = "https://own.proxy.test";
  const sites: SiteContext = {
    domain: "proxy.test",
    root: "https://proxy.test",
    label: "k6wjalxihe6pja6woodbryo47k",
    key: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
    site: "https://site-a.test",
    toolbar: false,
    engine: "Google",
    lang: "auto",
  };
  const onSite = (overrides: Partial<PageContext> = {}) =>
    context({
      origin: own,
      target: new URL("https://site-a.test/x"),
      navigation: true,
      destination: "document",
      uiOrigin: "https://proxy.test",
      sites,
      ...overrides,
    });
  const configOf = (html: string) =>
    JSON.parse(
      (/data-girici="([^"]*)"/.exec(html)?.[1] ?? "null")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&"),
    ) as ClientConfig;

  it("marks site documents and gives them their site context", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "text/html"]], '<p>x</p><iframe srcdoc="<p>y</p>"></iframe>'),
      onSite(),
    );
    expect(res.headers.get("origin-agent-cluster")).toBe("?1");
    const html = await res.text();
    expect(configOf(html).sites).toEqual(sites);
    expect(html.match(/&amp;quot;sites&amp;quot;/g)).toHaveLength(1);
  });

  it("keeps a same-host referrer where the page asks for none", async () => {
    const page = [
      '<meta name="referrer" content="no-referrer"><meta name="Referrer" content="never">',
      '<form rel="noreferrer nofollow" method="post"></form><a rel="noreferrer" referrerpolicy="no-referrer">x</a>',
      '<meta name="description" content="no-referrer">',
    ].join("");
    const res = await buildPageResponse(
      upstream(
        [
          ["content-type", "text/html"],
          ["referrer-policy", "no-referrer, strict-origin-when-cross-origin, never"],
        ],
        page,
      ),
      onSite(),
    );
    expect(res.headers.get("referrer-policy")).toBe("same-origin, strict-origin-when-cross-origin, same-origin");
    const html = await res.text();
    expect(html).toContain('<meta name="referrer" content="same-origin"><meta name="Referrer" content="same-origin">');
    expect(html).toContain('<form rel="noopener nofollow" method="post">');
    expect(html).toContain('<a rel="noopener" referrerpolicy="same-origin">');
    expect(html).toContain('<meta name="description" content="no-referrer">');

    const single = await buildPageResponse(
      upstream(
        [
          ["content-type", "text/html"],
          ["referrer-policy", "no-referrer"],
        ],
        page,
      ),
      context({ navigation: true, destination: "document" }),
    );
    expect(single.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await single.text()).toContain('<meta name="referrer" content="no-referrer">');
  });

  it("marks every other response on a site host too", async () => {
    const image = await buildPageResponse(
      upstream([["content-type", "image/png"]], "png"),
      onSite({ destination: "image", navigation: false }),
    );
    expect(image.headers.get("origin-agent-cluster")).toBe("?1");
    const empty = await buildPageResponse(upstream([], null, 204), onSite());
    expect(empty.headers.get("origin-agent-cluster")).toBe("?1");
  });

  it("leaves single-origin pages unmarked", async () => {
    const res = await buildPageResponse(
      upstream([["content-type", "text/html"]], "<p>x</p>"),
      context({ navigation: true, destination: "document" }),
    );
    expect(res.headers.get("origin-agent-cluster")).toBeNull();
    expect(configOf(await res.text()).sites).toBeUndefined();
  });

  it("sends a site host's sign-in to the root with an absolute next", async () => {
    const res = await buildPageResponse({ ok: false, code: "auth", status: 401 }, onSite());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://proxy.test/_g/login?next=https%3A%2F%2Fsite-a.test%2Fx");
    const master = new MasterSealer(new Uint8Array(32).fill(3));
    const sealed = await buildPageResponse(
      { ok: false, code: "auth", status: 401 },
      onSite({ address: (url) => master.seal(url) }),
    );
    const next = new URL(sealed.headers.get("location")!).searchParams.get("next")!;
    expect(next).toBe(own + master.seal(new URL("https://site-a.test/x")));
    expect(next.startsWith(`${own}/~/x/`)).toBe(true);
  });

  it("links its error pages home to the root", async () => {
    const res = await buildPageResponse({ ok: false, code: "connect", status: 502 }, onSite());
    expect(await res.text()).toContain('href="https://proxy.test/"');
    const unverified = await buildPageResponse(
      upstream([["content-type", "text/html"]], "<p>x</p>"),
      onSite({ runtimeAvailable: async () => false }),
    );
    expect(await unverified.text()).toContain('href="https://proxy.test/"');
  });
});

describe("buildPageResponse streaming a page", () => {
  const html = (body: ReadableStream<Uint8Array>): TransportResult => ({
    ok: true,
    response: { status: 200, headers: [["content-type", "text/html"]], setCookies: [], body },
  });

  it("hands out the start of a page before the rest arrives", async () => {
    const encoder = new TextEncoder();
    let finish = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`<!doctype html><html><head><title>t</title></head><body>${"x".repeat(2000)}`),
        );
        finish = () => {
          controller.enqueue(encoder.encode("<p>end</p>"));
          controller.close();
        };
      },
    });
    const kept: Promise<unknown>[] = [];
    const res = await buildPageResponse(
      html(body),
      context({ navigation: true, destination: "document", waitUntil: (promise) => kept.push(promise) }),
    );
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toMatch(/<head><script src="[^"]*\/_g\/client\.test\.js"/);
    expect(kept).toHaveLength(1);
    finish();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      rest += new TextDecoder().decode(chunk.value);
    expect(rest).toContain("<p>end</p>");
    await expect(kept[0]).resolves.toBeUndefined();
  });

  it("decodes a page by the charset its first bytes name, even split across chunks", async () => {
    const bytes = [
      ...new TextEncoder().encode('<html><head><meta charset="windows-1254"></head><body>'),
      0xfe,
      0xfd,
      0xf0,
      ...new TextEncoder().encode("</body>"),
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const res = await buildPageResponse(html(body), context({ navigation: true, destination: "document" }));
    expect(await res.text()).toContain("<body>şığ</body>");
  });
});
