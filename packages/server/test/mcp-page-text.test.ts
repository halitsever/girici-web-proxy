import { describe, expect, it } from "vitest";
import { pageText } from "../src/mcp/page-text.ts";

const BASE = new URL("https://site.test/dir/page");
const read = (html: string) => pageText(html, BASE).text;

describe("pageText", () => {
  it("keeps headings, paragraphs, lists and absolute links", () => {
    const page = pageText(
      `<!doctype html><html><head><title> A
        page </title><style>p{}</style></head><body><h1>Hello <em>there</em></h1>
        <p>One   two<br>three &amp; four, <a href="../next?a=1">the <b>next</b> page</a>.</p>
        <ul><li>first</li><li><a href="/second">second</a></li></ul></body></html>`,
      BASE,
    );
    expect(page.title).toBe("A page");
    expect(page.text).toBe(
      "# Hello there\n\nOne two\nthree & four, [the next page](https://site.test/next?a=1).\n\n" +
        "- first\n- [second](https://site.test/second)",
    );
  });

  it("leaves out scripts, styles and other text no reader sees", () => {
    expect(
      read(
        `<p>a</p><script>if (1 < 2) x("<p>no</p>")</script><noscript>no</noscript><template><p>no</p></template>
         <svg><title>no</title><text>no</text></svg><p>b</p>`,
      ),
    ).toBe("a\n\nb");
  });

  it("reads a page that leaves out its head and body tags", () => {
    expect(pageText("<title>T</title><p>text", BASE)).toEqual({ title: "T", text: "text" });
    expect(read("<head><title>T</title><body><p>text")).toBe("text");
  });

  it("drops links that lead nowhere the tool can open, and keeps their text", () => {
    expect(read(`<a href="javascript:x()">run</a> <a href="#top">top</a> <a href="mailto:a@b.c">mail</a>`)).toBe(
      "run top mail",
    );
    expect(read(`<a href="/x"><img src="i.png"></a>end`)).toBe("end");
    expect(read(`<a href="/x"><img src="i.png" alt="Logo"></a>`)).toBe("[[image: Logo]](https://site.test/x)");
  });

  it("follows the page's base address", () => {
    expect(read(`<head><base href="https://other.test/a/"></head><body><a href="b">b</a>`)).toBe(
      "[b](https://other.test/a/b)",
    );
  });

  it("keeps preformatted text and table cells apart", () => {
    expect(read("<pre>a\n  b</pre><table><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></table>")).toBe(
      "a\n  b\n\n1 | 2\n3",
    );
  });

  it("takes time only in step with a hostile page's length", () => {
    const size = 2 * 1024 * 1024;
    const fill = (piece: string) => piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
    for (const piece of [
      "<b>",
      "<div><p><a href=/x>x",
      "</x>",
      "<svg>",
      "<svg/>",
      "<!--",
      "<",
      "<a href=&amp;",
      "&amp;",
      "<title>",
      "<pre> ",
      "<td>",
      "<script>",
      "<a b=",
      " ",
    ]) {
      const page = fill(piece);
      const started = performance.now();
      pageText(page, BASE);
      expect(performance.now() - started, piece).toBeLessThan(3_000);
    }
  });

  it("goes on after a drawing that closes itself", () => {
    expect(read("<p>a<svg/>b<svg><svg/><title>no</title></svg>c")).toBe("abc");
  });
});
