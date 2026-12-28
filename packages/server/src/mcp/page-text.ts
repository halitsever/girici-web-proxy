import { Tokenizer, type TokenizerCallbacks } from "htmlparser2";

/** Elements whose text no reader sees. */
const HIDDEN = new Set(["script", "style", "noscript", "template", "svg", "math", "iframe", "object", "select"]);
/** The only elements that a `/>` closes in HTML. */
const FOREIGN = new Set(["svg", "math"]);
const PARAGRAPHS = new Set(["p", "blockquote", "ul", "ol", "table", "pre", "section", "article", "form", "figure"]);
const LINES = new Set(["div", "tr", "dt", "dd", "header", "footer", "nav", "main", "aside", "figcaption"]);
const HEADING = /^h([1-6])$/;
const READ_ATTRIBUTES = new Set(["href", "alt"]);

export interface PageText {
  title: string;
  text: string;
}

/**
 * Turns a page into plain text with Markdown headings, lists and links. It reads the tags as a stream and keeps no
 * stack of open elements, which a hostile page could nest deep enough to block the server for minutes.
 */
export function pageText(html: string, base: URL): PageText {
  const reader = new PageReader(html, base);
  const tokenizer = new Tokenizer({ decodeEntities: true }, reader);
  tokenizer.write(html);
  tokenizer.end();
  return reader.finish();
}

class PageReader implements TokenizerCallbacks {
  readonly #html: string;
  readonly #out = new TextWriter();
  #base: URL;
  #title = "";
  #titles = 0;
  #inTitle = false;
  /** The hidden element being skipped, and how many of the same name are open inside it. */
  #hidden: { name: string; depth: number } | null = null;
  #link: { href: string; start: number } | null = null;
  #tag = "";
  #attributes: Record<string, string> = {};
  #attribute = "";
  #value = "";

  constructor(html: string, base: URL) {
    this.#html = html;
    this.#base = base;
  }

  finish(): PageText {
    this.#closeLink();
    return { title: this.#title.replace(/\s+/g, " ").trim(), text: this.#out.finish() };
  }

  ontext(start: number, end: number): void {
    this.#text(this.#html.slice(start, end));
  }

  ontextentity(codepoint: number): void {
    this.#text(String.fromCodePoint(codepoint));
  }

  onopentagname(start: number, end: number): void {
    this.#tag = this.#html.slice(start, end).toLowerCase();
    this.#attributes = {};
  }

  onattribname(start: number, end: number): void {
    this.#attribute = this.#html.slice(start, end).toLowerCase();
    this.#value = "";
  }

  onattribdata(start: number, end: number): void {
    if (READ_ATTRIBUTES.has(this.#attribute)) this.#value += this.#html.slice(start, end);
  }

  onattribentity(codepoint: number): void {
    if (READ_ATTRIBUTES.has(this.#attribute)) this.#value += String.fromCodePoint(codepoint);
  }

  /** The first of two attributes with one name counts, as in browsers. */
  onattribend(): void {
    if (READ_ATTRIBUTES.has(this.#attribute)) this.#attributes[this.#attribute] ??= this.#value;
  }

  onopentagend(): void {
    this.#open(this.#tag, this.#attributes);
  }

  onselfclosingtag(): void {
    this.#open(this.#tag, this.#attributes);
    if (FOREIGN.has(this.#tag)) this.#close(this.#tag);
  }

  onclosetag(start: number, end: number): void {
    this.#close(this.#html.slice(start, end).toLowerCase());
  }

  /** A `<title>` inside a drawing is markup like any other. */
  isInForeignContext(): boolean {
    return this.#hidden !== null && FOREIGN.has(this.#hidden.name);
  }

  oncdata(): void {}
  oncomment(): void {}
  ondeclaration(): void {}
  onprocessinginstruction(): void {}
  onend(): void {}

  #text(data: string): void {
    if (this.#inTitle) this.#title += data;
    else if (!this.#hidden) this.#out.text(data);
  }

  #open(name: string, { href, alt }: Record<string, string>): void {
    const out = this.#out;
    if (this.#hidden) {
      if (name === this.#hidden.name) this.#hidden.depth++;
      return;
    }
    if (HIDDEN.has(name)) {
      this.#hidden = { name, depth: 1 };
      return;
    }
    const heading = HEADING.exec(name);
    if (heading) out.block(`${"#".repeat(Number(heading[1]))} `);
    else if (name === "title") this.#inTitle = this.#titles++ === 0;
    else if (name === "base" && href) this.#base = URL.parse(href, this.#base) ?? this.#base;
    else if (name === "li") out.line("- ");
    else if (name === "br") out.line();
    else if (name === "td" || name === "th") out.cell();
    else if (PARAGRAPHS.has(name)) out.block();
    else if (LINES.has(name)) out.line();
    else if (name === "img" && alt?.trim()) out.text(`[image: ${alt.trim()}]`);
    else if (name === "a") {
      this.#closeLink();
      const target = linkTarget(href, this.#base);
      if (target) this.#link = { href: target, start: out.mark() };
    }
    if (name === "pre") out.pre++;
  }

  #close(name: string): void {
    if (this.#hidden) {
      if (name === this.#hidden.name && --this.#hidden.depth === 0) this.#hidden = null;
      return;
    }
    if (name === "title") this.#inTitle = false;
    else if (name === "a") this.#closeLink();
    else if (HEADING.test(name) || PARAGRAPHS.has(name)) this.#out.block();
    else if (LINES.has(name) || name === "li") this.#out.line();
    if (name === "pre") this.#out.pre = Math.max(0, this.#out.pre - 1);
  }

  #closeLink(): void {
    if (this.#link) this.#out.link(this.#link.start, this.#link.href);
    this.#link = null;
  }
}

/** Only addresses the page tool can open; a fragment of the same page leads nowhere new. */
function linkTarget(href: string | undefined, base: URL): string | null {
  if (!href || href.startsWith("#")) return null;
  const url = URL.parse(href, base);
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url.href : null;
}

/** Collects text in pieces; line breaks wait until text follows, so empty elements leave no gaps. */
class TextWriter {
  pre = 0;
  readonly #parts: string[] = [];
  #breaks = 0;
  #prefix = "";
  #space = false;

  block(prefix = ""): void {
    this.#break(2, prefix);
  }

  line(prefix = ""): void {
    this.#break(1, prefix);
  }

  cell(): void {
    if (this.#breaks === 0 && this.#parts.length > 0) this.#parts.push(" | ");
    this.#space = false;
  }

  text(data: string): void {
    if (this.pre > 0) {
      if (data) this.#write(data);
      return;
    }
    const words = data.replace(/\s+/g, " ");
    const trimmed = words.trim();
    if (words.startsWith(" ")) this.#space = true;
    if (!trimmed) return;
    this.#write(trimmed);
    this.#space = words.endsWith(" ");
  }

  mark(): number {
    return this.#parts.length;
  }

  /** Wraps what was written since `start`; a link around no text leaves nothing. */
  link(start: number, href: string): void {
    const label = this.#parts.splice(start).join("");
    // The breaks and the list or heading mark written with the first word stay in front of the link.
    const lead = /^\s*(?:#{1,6} |- )?/.exec(label)?.[0] ?? "";
    const text = label.slice(lead.length).replace(/\s+/g, " ").trim();
    if (text) this.#parts.push(`${lead}[${text}](${href})`);
    else if (label) this.#parts.push(label);
  }

  finish(): string {
    return this.#parts.join("").trim();
  }

  #break(count: number, prefix: string): void {
    this.#breaks = Math.max(this.#breaks, count);
    this.#prefix = prefix || this.#prefix;
    this.#space = false;
  }

  #write(value: string): void {
    if (this.#breaks > 0) {
      if (this.#parts.length > 0) this.#parts.push("\n".repeat(this.#breaks));
      this.#parts.push(this.#prefix);
    } else if (this.#space && this.#parts.length > 0) {
      this.#parts.push(" ");
    }
    this.#breaks = 0;
    this.#prefix = "";
    this.#space = false;
    this.#parts.push(value);
  }
}
