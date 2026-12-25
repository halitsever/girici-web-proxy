---
title: "Ultraviolet Proxy Is Archived: Scramjet and Alternatives"
titleTemplate: false
description: "Ultraviolet proxy was archived in November 2026. What still works, how to move to Scramjet, and when a self-hosted proxy like Girici fits better."
headline: "Ultraviolet proxy is archived: what to use instead"
date: "2026-12-25"
keyword: "ultraviolet proxy"
faq: [{"q": "Is Ultraviolet proxy still maintained?", "a": "No. Titanium Network archived the repository on 21 November 2026 and marks it as fully unsupported. The npm package is deprecated too. The project points people to Scramjet."}, {"q": "Is Scramjet better than Ultraviolet?", "a": "For anything new, yes, because it is the one still being fixed. It does the same job, comes from the group whose transport libraries Ultraviolet already used, and had commits on 24 December 2026. Its README still calls it experimental."}, {"q": "Is an Ultraviolet proxy safe?", "a": "The code no longer gets security fixes, and a public site running it is only as trustworthy as the person who runs it. They choose the transport and serve the page's code, so do not sign in to accounts through a public instance."}, {"q": "Does Ultraviolet need a server?", "a": "Yes. The page rewriting runs in your browser, but a browser cannot open connections to any site on its own, so a server has to pass the traffic on."}]
---

# Ultraviolet proxy is archived: what to use instead

<p class="post-meta">By <a href="https://halit.org">Halit Sever</a> · <time datetime="2026-12-25">25 December 2026</time></p>

<p class="lead">Ultraviolet is an open source web proxy that rewrites sites inside your browser with a service worker. Its authors archived it on 21 November 2026 and tell people to move to Scramjet. Sites already running it keep working for now, but nobody will fix them when a browser or a big website changes. If you are building a proxy frontend, go to Scramjet. If you want a private proxy for yourself or a small group, look at one with accounts and server protection built in, such as Girici.</p>

I write [Girici](/), so read the comparison with that in mind. The facts about the other two come from their repositories, read on 25 December 2026.

## What happened to Ultraviolet

The [Ultraviolet repository](https://github.com/titaniumnetwork-dev/Ultraviolet) is read-only. Its README opens with a warning that the project "is fully unsupported" and "has been superseded by Scramjet". Three things follow from that:

- **The app is archived too.** [Ultraviolet-App](https://github.com/titaniumnetwork-dev/Ultraviolet-App), the version people deployed, carries the same warning.
- **The npm package is deprecated.** `@titaniumnetwork-dev/ultraviolet` stops at 3.2.10, and installing it prints a notice to switch.
- **Security fixes stop.** That matters more here than in most libraries, because a web proxy runs other people's scripts all day.

A working copy won't break on the day of the archive. It breaks the next time a site you use ships code the rewriter doesn't understand.

## Ultraviolet, Scramjet and Girici side by side

| | Ultraviolet | Scramjet | Girici |
| --- | --- | --- | --- |
| Status | Archived 21 November 2026 | Active, last commit 24 December 2026 | Active |
| What it is | Library, with an example app | Library, with a project generator | Finished app with a UI |
| Rewrites pages | In the browser, service worker | In the browser, service worker | In the browser, service worker |
| Who can decrypt HTTPS traffic | Depends on the transport | Depends on the transport | The server |
| Accounts | You build them | You build them | Admin login, private by default |
| Way to run it | Node.js | Node.js 22 | Docker image |
| Licence | AGPL-3.0 | AGPL-3.0 | AGPL-3.0 |

## Moving from Ultraviolet to Scramjet

Scramjet comes from Mercury Workshop, the group behind the transport libraries Ultraviolet used. It is the closest replacement: also a library, also service-worker based, with a rewriter written in Rust and compiled to WebAssembly.

Its [wiki](https://github.com/MercuryWorkshop/scramjet/wiki/Bootstrap-a-new-app) gives this as the quickest start, on Node.js 22:

```bash
npx create-proxy-app
cd my-proxy
npm install
npm run dev
```

That gives you an Express server, a Wisp server, a transport and a plain HTML page on `http://localhost:3030`. Two things to know before you plan around it:

- **It is a new API, not an upgrade.** You replace the Ultraviolet config and service worker with Scramjet's controller. If your site has its own design, follow the wiki page on installing into an existing app.
- **Check which version you get.** On 25 December npm's stable version was 2.1.0, while a 3.0.0 alpha was already out.

## The difference that matters: where TLS ends

All three rewrite pages in the browser. They differ in what the server gets to see.

Ultraviolet and Scramjet don't fetch pages themselves. They hand that to a transport. With [epoxy](https://github.com/MercuryWorkshop/epoxy-tls) or [libcurl](https://github.com/MercuryWorkshop/libcurl-transport), the TLS connection is made inside your browser in WebAssembly, and the server only passes encrypted bytes over the Wisp protocol. It sees which host you connect to, but not the page. The older Bare transport has no such protection, and Ultraviolet-App's README itself labels it "unencrypted!".

Girici works the other way. Its relay makes the HTTPS request on the server, so whoever runs the server is able to read the traffic. The [threat model](/guide/threat-model) says so plainly.

So on this point Scramjet with an encrypted transport is the better design. Two limits apply, though. The operator also serves the page and the service worker, so a dishonest one can change that code and read everything anyway. And as a visitor you have no easy way to tell which transport a public site uses. On a stranger's proxy, don't sign in, whichever of the three it runs.

## When Girici fits better

Scramjet gives you an engine. You add the login, the limits and the interface. Girici is the finished app for someone who wants to run a proxy rather than build one:

- **Closed by default.** A new instance is claimed with a code from the server log, and only the admin can browse until public access is turned on.
- **Your network stays out of reach.** Because the server makes the requests, it can check them: no private or loopback addresses, and the address it checked is the one it dials. A Wisp server needs its own rules for this.
- **Limits and a blocked sites list** in the settings page.
- **YouTube** plays to the end with tokens made on the server. [How that works](/blog/youtube-web-proxy).

```bash
docker run -d --name girici -p 3000:3000 -v girici_data:/data halitsever/girici-web-proxy:latest
docker logs girici 2>&1 | grep "setup code"
```

Open `http://localhost:3000` and enter the code. For other devices it needs HTTPS, which the [deploy page](/deploy/) covers.

It isn't a drop-in replacement. You can't embed it in your own frontend as a library, and some sites that Scramjet lists as supported don't fully work in Girici: Discord loads without live updates and Instagram sends you to its sign-in page. The [supported sites](/guide/supported-sites) table has the tested list.

## Which one to pick

| You want to | Use |
| --- | --- |
| Keep an existing Ultraviolet site alive | Scramjet, moved over before the next breakage |
| Build your own proxy site or embed one in an app | Scramjet |
| Run a private proxy for yourself or a few people | Girici |
| Open one public page, once | Any public web proxy, [after reading what it logs](/blog/proxyium-alternative) |
| Send a whole device through another network | A VPN, not a web proxy. [The difference](/blog/vpn-vs-proxy) |

Whatever you host yourself, expect sites to judge your server's address. Scramjet's example app and Girici's docs give the same warning: from a datacenter IP, YouTube and CAPTCHAs are less reliable than from a home connection.

## FAQ

### Is Ultraviolet proxy still maintained?

No. Titanium Network archived the repository on 21 November 2026 and marks it as fully unsupported. The npm package is deprecated too. The project points people to Scramjet.

### Is Scramjet better than Ultraviolet?

For anything new, yes, because it is the one still being fixed. It does the same job, comes from the group whose transport libraries Ultraviolet already used, and had commits on 24 December 2026. Its README still calls it experimental.

### Is an Ultraviolet proxy safe?

The code no longer gets security fixes, and a public site running it is only as trustworthy as the person who runs it. They choose the transport and serve the page's code, so do not sign in to accounts through a public instance.

### Does Ultraviolet need a server?

Yes. The page rewriting runs in your browser, but a browser cannot open connections to any site on its own, so a server has to pass the traffic on.

## Related posts

- [How to create your own web proxy server with Docker](/blog/create-web-proxy-server-docker)
- [Proxy server vs a proxy in the browser: how web proxies work](/blog/proxy-server-browser)
- [Why a web proxy needs an SSRF guard](/blog/ssrf-web-proxy)
- [All posts](/blog/)
