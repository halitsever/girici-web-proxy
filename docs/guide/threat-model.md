---
title: "Threat model"
description: "What Girici protects, what it cannot protect, and what the person running a web proxy instance can see."
---

# What Girici protects, and what it cannot

This page says what Girici protects, what it cannot protect, and what the person running it can see. Read it before
you run a public instance or sign in to accounts through someone else's.

## Who is involved

- **The operator** runs the server and controls its code, logs, network and any reverse proxy in front of it.
- **Visitors** use the proxy in their browser. With public access off, only the admin can browse.
- **Proxied sites** are any page a visitor opens. Treat them as hostile: Girici runs their scripts.
- **The network** between the visitor and Girici, and between Girici and the sites.

## What Girici protects

- **The server's own network.** Every target passes an SSRF guard before Girici connects: no private, loopback or
  link-local addresses, only ports 80, 443, 8080 and 8443, and the checked address is the one it dials, so DNS
  rebinding cannot swap it.
- **Access.** Once the admin exists, the relay needs a signed-in session unless the admin turns on public access. A
  fresh instance can only be claimed with the setup code from the server log. Account changes ask for the current
  password.
- **AI assistants.** The [MCP server](/guide/mcp) is off until the admin makes a token. The token lets an assistant read
  public pages through the same target checks as the relay, and opens neither the admin API nor anyone's cookies.
- **Cross-site requests to Girici itself.** The relay and the admin API refuse requests from other origins.
- **Abuse limits.** Per-client rate limits on the relay and on sign-in, a cap on WebSockets per client, and a blocked
  sites list.
- **Logs.** At the default log level Girici does not log target URLs, cookies or tokens.
- **Separation between sites in the browser, as far as one origin allows.** Each site gets its own cookie jar, its
  storage is kept apart by name, and windows of other sites are wrapped. The next section lists where that stops.

## Single origin: the known limits

Every proxied site runs on Girici's own origin, for example `https://proxy.example`. The browser therefore treats
all of them as one site, and Girici has to rebuild the walls between them in JavaScript. That works for the ways
pages usually reach each other, but not for all of them. These gaps are known and remain open:

- **Computed window and `location` access through an alias.** Girici rewrites computed access written on a window,
  a document or a classic script's top-level `this`, such as `self["loc" + "ation"] = url`, `window[k] += x`,
  `frames[i]`, `window[i]`, `window["name"]`, `const { [k]: l } = window` and `{ ...window }`. It also hooks
  `Reflect.get`, `Reflect.set`, `Object.getOwnPropertyDescriptor(s)`, `Object.assign`, `Object.values`,
  `Object.entries` and `__lookupGetter__`, so `Reflect.set(window, "location", url)`,
  `Object.assign(window, { location: url })` or `Object.getOwnPropertyDescriptor(window, "location").get` get the
  stand-in for any window or document. Some ways around this remain:
  - a window or document the rewriter cannot see by its name, such as `const w = window; w[k] = url`, a function
    parameter or an array element;
  - a frame named in plain dot syntax, such as `window.someFrameName`, which looks like any other global;
  - reflection on another window's frames by index or value, such as `Reflect.get(otherWindow, 0)` or
    `Object.values(otherWindow)`.

  A page written to leave the proxy can still do so this way.
- **Rewriters run in the page realm.** The code that rewrites a page's scripts and HTML runs in the same JavaScript
  world as the page. A hostile page can interfere with it and with the built-ins it relies on.
- **Shared workers are found by address.** A page that reaches the browser's own `SharedWorker` can connect to
  another site's running shared worker. Within a few seconds of a page of that site connecting to it, it can also
  start that worker again.
- **Windows that start blank.** A page from another site that loads in a frame the embedding page created blank (its
  address set before insertion, or parser-inserted and adopted before its first page arrives) still runs on hooks
  from the embedding page's JavaScript world. So does one that a server redirect brings into a popup the opener
  opened for one of its own pages, and in Chromium one that a link or form opens in a new named window when the page
  stops the click or submit event from reaching Girici. Only per-site origin isolation, described below, separates
  these fully.
- **Storage buckets are not partitioned.** In Chromium, `navigator.storageBuckets` opens buckets by a name every site
  shares, with their own databases, caches and file system.
- **Blob URLs are only partly separated.** A page that asks for another site's `blob:` URL through `fetch` or
  `XMLHttpRequest` gets the error a revoked URL gives, and so does a frame or window that navigates to one. Each page
  and worker remembers the URLs it made and answers the others when they ask. Some reads still get through:
  - an image, media, script, style or other element that loads the URL, read back through a canvas or the element
    itself;
  - a worker started from it, `importScripts` and a synchronous `XMLHttpRequest`, which cannot wait for an answer;
  - a page or worker that does not answer within a moment, for example because it is busy;
  - a page that reaches the browser's own `fetch`, as in the gaps above.
- **`HttpOnly` is not a boundary.** Girici keeps cookies in its own store on the shared origin.

In practice, a hostile site you open through Girici may be able to read or change what other sites stored through
the same Girici in the same browser profile, including their sign-ins, or leave the proxy. Keep untrusted sites and
accounts you care about in different browser profiles, and clear site data when you are done.

[Subdomain mode](/guide/subdomain-mode) puts each site on a subdomain of its own, so the browser enforces these walls
itself. It is optional and needs wildcard DNS and a wildcard certificate.

## In subdomain mode

With `GIRICI_SITE_DOMAIN` set, each site (a scheme plus a registrable domain) runs on its own host, and the browser's
same-origin rule separates sites. Between sites, most of the gaps listed above close:

- **Window access.** Another site's window, reached as `frames[i]`, `window[i]`, by name or through a computed
  `location`, is a real cross-origin window, and the browser refuses access to it.
- **Rewriters in the page realm.** A page that breaks its own rewriter reaches only its own host's data.
- **The origin private file system and blob URLs.** Both belong to one host.
- **Shared workers.** A shared worker's address belongs to its site's host, so another site cannot reach it.
- **Girici's own storage.** A page reaches only the cookie jar and storage of its own host.
- **The UI.** History and settings live on the root, a different origin from every site.

What stays open, and what the mode adds:

- Origins of one site, such as `www.example.com` and `accounts.example.com`, share one host. Girici separates them in
  JavaScript as in single-origin mode, and `HttpOnly` is still not a boundary between them.
- A page can still navigate its own tab out of the proxy through a computed `location` write on an alias, as above.
- Site labels appear in DNS lookups and the TLS handshake, so a network observer sees one stable label per site. Any
  page a visitor allowed to browse opens gets the label key and can match labels to sites; a signed-out visitor of a
  private instance learns no site's host.
- Navigations between sites arrive cross-site, without a `Referer`, and a POST carries `Origin: null`. A form post with
  no referrer at all counts as cross-site, so a page's `no-referrer` policy in its headers or markup becomes
  `same-origin`, which keeps the referrer on the page's own host. A plain load without a referrer counts as direct.
- In WebKit, a form that uploads files to another site loses its fields and files. In every browser, a multipart POST
  to a site never opened before stops at a page that explains why. WebKit gives an embedded site its own worker install
  and cookie jar for each site that embeds it.
- Browser protections keyed to the site, such as HTTP cache partitioning, the `window.name` reset, process-per-site
  and SameSite, see one site for all Girici hosts.
- A page can set cookies for the shared domain. It cannot read Girici's own cookies, and a same-name cookie it plants
  cannot replace them: Girici reads every value, keeps only signed ones and merges settings to the more private choice.
  A flood can still make every host answer `431`, as in single-origin mode, or push Girici's own cookies out of the
  browser's per-domain limit, which signs the site hosts out and resets settings.
- Form posts moved to another site's host are sent again as UTF-8. Messages from a host under the sender's site reach
  the page as copies with `isTrusted` false once the service worker confirms the host.
- The first visit to each site costs a round trip and about 700 KB of engine before compression.
- With third-party cookies allowed, subresource cookies are partitioned per embedding site.
- `localStorage` that a site writes while embedded shares browser storage with its top-level copy in all three
  engines; Girici's storage prefix keeps them apart.

[Subdomain mode](/guide/subdomain-mode#known-limits) explains each of these.

## What the operator sees

Girici is not end-to-end encrypted. TLS to the real site ends at the Girici server, so the operator can see
everything a visitor does through it:

- every address opened, with request and response headers and bodies;
- cookies, passwords typed into proxied sites, and tokens;
- WebSocket messages.

Default logs leave these out, but the operator can change the log level, run modified code or record traffic. A
reverse proxy or CDN in front of Girici that terminates TLS, such as Cloudflare, sees the same. An upstream proxy
set with `GIRICI_UPSTREAM_PROXY` sees which hosts you visit, and the full content of plain `http://` sites.

Only use a Girici instance whose operator you trust with that data, and do not sign in to important accounts
through a public instance.

## What the sites see

Sites see the Girici server's IP address, or the upstream proxy's, not the visitor's. They still see what the
browser sends: the user agent, screen size, fonts and everything a fingerprinting script can read. Girici is not an
anonymity tool.

## Public instances

With **Public access** on, anyone can send traffic from your server's IP. Expect abuse reports, blocklists and bot
checks on that address. Keep the rate limit on, use the blocked sites list, and put Girici behind a reverse proxy
with a correct `GIRICI_TRUST_PROXY` value (see [Reverse proxies](/guide/reverse-proxy)), or every visitor shares one
rate limit.

- The [shared-link warning](/guide/admin-and-auth#shared-link-warning) tells a visitor who arrives by link that the
  page comes from another site through a proxy. It does not prove that site is genuine: the address bar shows your
  server, so a phishing page looks as trustworthy as the real one.
- The [browser check](/guide/admin-and-auth#browser-check) raises the cost of automated abuse. It does not stop a
  determined client, which can solve the puzzle like any browser.

## Out of scope

- Hiding proxy use from a site's bot checks. A correct proxy can still be refused.
- Protecting visitors from the operator.
- Traffic analysis by someone watching the network.

Report anything that breaks the protections above privately, as described in the
[security policy](https://github.com/halitsever/girici-web-proxy/security/policy).
