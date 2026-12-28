---
title: "MCP server"
description: "Let Claude, Cursor and other AI assistants read web pages through your own Girici server with the built-in MCP server."
---

# MCP server for AI assistants

Girici has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server. An AI assistant connected to it
can read web pages through your Girici server, so sites see the server's address and your blocked sites list applies.

It is off until you create a token.

## Turn it on

1. Sign in and open **MCP** in the menu.
2. Enter your current password and press **Create token**.
3. Copy the token. Girici keeps only a hash of it, so it cannot show it again.

The page then shows ready-made settings with your address and token in them.

**Create new token** replaces the token, and assistants that use the old one lose access. **Turn off** removes it.
Changing or resetting the admin password removes it too. **Sign out everywhere** does not.

## Connect an assistant

The server speaks Streamable HTTP at `/_g/mcp` and takes the token as a Bearer token.

Claude Code:

```bash
claude mcp add --transport http girici https://proxy.example.com/_g/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

Cursor and other apps that read an `mcpServers` list:

```json
{
  "mcpServers": {
    "girici": {
      "url": "https://proxy.example.com/_g/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

An app that can only sign in with OAuth, with no place for a header, cannot connect.

## What it can do

There is one tool, `open_page`. It takes the address of a page and returns its text, with headings, lists and links in
Markdown.

| Argument | Default | What it does |
| --- | --- | --- |
| `url` | required | The address, starting with `http://` or `https://`. |
| `start` | `0` | The character to start from, for the next part of a long page. |
| `length` | `20000` | The most characters to return, up to 100,000. |

- It sends a plain GET. It does not send cookies, sign in, submit forms or run scripts, so a page that builds itself
  with JavaScript may come back nearly empty.
- It reads the first 2 MB of a page, follows up to five redirects and waits up to 30 seconds.
- Images, archives and other files that are not text are named, not returned.

## Safety

- Every address, redirects included, passes the same checks as the proxy: the blocked sites list, public addresses only,
  and ports 80, 443, 8080 and 8443.
- The token is needed even when **Public access** is on. Whoever has it can read public pages through your server, but
  cannot sign in or change settings. Like the admin, it is not held to the rate limit or the bandwidth limits.
- Pages opened through the proxy cannot reach the MCP server.
- Page loads count in **Settings → Status**. Addresses are not logged.
- Text on a page can try to give your assistant orders. Girici tells the assistant to treat pages as information only,
  but that is no guarantee, so be careful with assistants that can act without asking you.

Use HTTPS on any address other than `localhost`, or the token crosses the network in plain text.
