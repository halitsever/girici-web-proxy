---
title: "Cloudflare Tunnel Error 1033: Causes and Fixes"
titleTemplate: false
description: "Error 1033 means Cloudflare found no healthy cloudflared connector for your hostname. How to check the tunnel's status, fix each case, and tell it from a 502."
headline: "Why Cloudflare shows error 1033 for a tunnel, and how to fix it"
date: "2026-11-28"
updated: "2026-12-09"
keyword: "error 1033 cloudflare tunnel error"
faq: [{"q": "What does error 1033 mean?", "a": "Error 1033 is the code Cloudflare shows for a Cloudflare Tunnel error: the hostname is routed to a tunnel, but Cloudflare cannot find a healthy cloudflared connector to send the request to. The tunnel is down, has never run, or DNS points at a different tunnel."}, {"q": "How do I fix Cloudflare Tunnel error 1033?", "a": "Check the tunnel's status in Networking, Tunnels or with cloudflared tunnel list, start or repair the cloudflared connector, and make sure the hostname's CNAME points at the running tunnel's cfargotunnel.com address."}, {"q": "Can I fix error 1033 as a visitor?", "a": "No. The site's cloudflared connector is not connected to Cloudflare, and nothing in your browser or network changes that. Try again later, or tell the site's owner."}, {"q": "Why do I get error 1033 when the tunnel is healthy?", "a": "The hostname's DNS record points at another tunnel, often an old one that was deleted or recreated. Point the CNAME at <tunnel ID>.cfargotunnel.com for the tunnel that is running."}]
---

# Why Cloudflare shows error 1033 for a tunnel, and how to fix it

<p class="post-meta">By <a href="https://halit.org">Halit Sever</a> · <time datetime="2026-11-28">28 November 2026</time></p>

<p class="lead">Error 1033 means Cloudflare cannot find a healthy <code>cloudflared</code> connector for the tunnel your hostname is routed to, so it has nowhere to send the request. The fix is almost always on the machine that should be running <code>cloudflared</code>, or in the hostname's DNS record.</p>

## What 1033 means

[Cloudflare's error 1033 page](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1033/) titles it "Cloudflare Tunnel error": the host is configured with Cloudflare Tunnel and Cloudflare is currently unable to resolve it. [Cloudflare Tunnel's common errors page](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/common-errors/) adds that Cloudflare "cannot find a healthy `cloudflared` instance" to receive the traffic.

Cloudflare answers these requests with HTTP status `530` and the error code 1033 on the page. It is not your application failing. If the tunnel were connected and your app were down, you would see a 502 instead (below).

## If you are only visiting the site

Nothing on your device causes 1033, so clearing the cache, switching browsers or turning a VPN on or off will not fix it. The site's tunnel is not connected to Cloudflare, and only whoever runs the site can start it again. Try later, or send the owner the address and the error code.

## Step 1: check the tunnel's status

In the Cloudflare dashboard, open **Networking**, then **Tunnels**, or run:

```bash
cloudflared tunnel list
```

(`tunnel list` needs a locally logged-in `cloudflared`; for a tunnel run with a token, use the dashboard.) Then act on the status Cloudflare shows:

| Status | Meaning | Fix |
| --- | --- | --- |
| Healthy | Connected through four connections | The tunnel is fine; go to step 2 |
| Inactive | The connector has never run | Install and run `cloudflared` on the origin |
| Down | The `cloudflared` process stopped | Start it again; check for a crash, a powered-off machine or network changes |
| Degraded | At least one connection failed | Read the `cloudflared` logs; check that firewalls allow Cloudflare Tunnel's IPs and ports |

The tunnel's overview page in the dashboard also lists its connectors, one per running `cloudflared`. An empty list means nothing is connected, whatever the hostname settings say.

`cloudflared` only makes outbound connections, to Cloudflare on port `7844`: UDP when it uses the `quic` protocol, TCP when it uses `http2`. A firewall or host provider that blocks outbound 7844 keeps the tunnel from connecting. Cloudflare's [firewall page](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/) lists the addresses to allow.

## Step 2: check DNS

If the tunnel is healthy and 1033 continues, the hostname may point at the wrong tunnel. The DNS record should be a CNAME to `<tunnel ID>.cfargotunnel.com` for the tunnel that is running. On FedRAMP High accounts the target is `<tunnel ID>.fed-cfargotunnel.com` instead, and Cloudflare notes that the normal target returns 1033 there even when the tunnel is healthy.

The usual way to get here is deleting a tunnel and creating a new one. The DNS record and the tunnel are separate objects, so the old CNAME stays behind and still points at the old tunnel's ID. Compare the ID in the record's target with the one in **Networking**, **Tunnels**, then edit the record's target. For a locally managed tunnel you can delete the old record and let `cloudflared` create a new one:

```bash
cloudflared tunnel route dns <tunnel name or ID> app.example.com
```

The `cfargotunnel.com` address also only serves DNS records in the same Cloudflare account as the tunnel, so a record in another account cannot use it.

## With Docker Compose

Girici's [reverse proxy guide](/guide/reverse-proxy#cloudflare-tunnel) runs `cloudflared` as a second service next to the app:

```yaml
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: ${TUNNEL_TOKEN}
```

When this setup shows 1033, check the connector first:

```bash
docker compose ps cloudflared          # is it running, or restarting in a loop?
docker compose logs --tail=50 cloudflared
```

Common causes: `TUNNEL_TOKEN` is empty because the `.env` file is missing, the token belongs to a different or deleted tunnel, the token was rotated in the dashboard (the old one can no longer open new connections), or the container cannot reach Cloudflare through an outbound firewall.

## Keep it from coming back

A tunnel started by hand in a terminal stops when that session ends or the machine reboots, and the hostname goes back to 1033. Run `cloudflared` so it starts by itself:

- **Linux service:** `sudo cloudflared service install <token>` with the token from the dashboard, or `cloudflared service install` for a locally managed tunnel with a `config.yml`. Check it with `systemctl status cloudflared`.
- **Docker Compose:** `restart: unless-stopped`, as in the file above, brings the container back after a crash or reboot.
- **A second connector:** run the same tunnel on another machine. Every connector shares the tunnel's ID, so when one stops, Cloudflare sends new requests through the other.

## 1033, 502 or 1016?

| You see | Tunnel connected? | Where the problem is |
| --- | --- | --- |
| Error 1033 | No | `cloudflared` is not running or not connected, or DNS points at another tunnel |
| 502 Bad Gateway | Yes | `cloudflared` cannot reach the service in the hostname's settings |
| Error 1016 | Any | Origin DNS error: Cloudflare cannot resolve the origin's address |

1016 is Cloudflare's generic origin DNS error, usually a missing record or a CNAME to a name that does not resolve. Cloudflare's own pages differ on tunnels: the [routing page](https://developers.cloudflare.com/tunnel/concepts/routing/#dns-records) says visitors see 1016 when a tunnel stops, while the 1033 and common errors pages tie a stopped tunnel to 1033. If a tunnel hostname shows 1016, run the same status and DNS checks as above.

For a 502, the tunnel logs say "Unable to reach the origin service". Cloudflare lists the causes: the service is not running (`connection refused`), the wrong protocol (`http` vs `https`), the wrong port, or certificate checks on an HTTPS origin.

In a Compose file, one 502 cause is easy to hit: inside the `cloudflared` container, `localhost` is the container itself. Point the public hostname at the app's service name, `http://girici:3000`, not `http://localhost:3000`, unless `cloudflared` runs directly on the host.

## After it works

Set `GIRICI_TRUST_PROXY=1` so Girici counts visitors by the address Cloudflare passes on, and keep its port 3000 closed to the internet. [Cloudflare Tunnel and WebSockets](/blog/cloudflare-tunnel-websocket) covers the settings that matter for realtime sites, and the [deploy page](/deploy/) has the other ways to run Girici with HTTPS.

## FAQ

### What does error 1033 mean?

Error 1033 is the code Cloudflare shows for a Cloudflare Tunnel error: the hostname is routed to a tunnel, but Cloudflare cannot find a healthy cloudflared connector to send the request to. The tunnel is down, has never run, or DNS points at a different tunnel.

### How do I fix Cloudflare Tunnel error 1033?

Check the tunnel's status in Networking, Tunnels or with cloudflared tunnel list, start or repair the cloudflared connector, and make sure the hostname's CNAME points at the running tunnel's cfargotunnel.com address.

### Can I fix error 1033 as a visitor?

No. The site's cloudflared connector is not connected to Cloudflare, and nothing in your browser or network changes that. Try again later, or tell the site's owner.

### Why do I get error 1033 when the tunnel is healthy?

The hostname's DNS record points at another tunnel, often an old one that was deleted or recreated. Point the CNAME at `<tunnel ID>.cfargotunnel.com` for the tunnel that is running.

## Related posts

- [Proxy server vs a proxy in the browser: how web proxies work](/blog/proxy-server-browser)
- [Carrying WebSockets through Cloudflare Tunnel and nginx](/blog/cloudflare-tunnel-websocket)
- [How to create your own web proxy server with Docker](/blog/create-web-proxy-server-docker)
- [All posts](/blog/)
