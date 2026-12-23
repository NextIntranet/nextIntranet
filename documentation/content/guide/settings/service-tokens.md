---
title: Service tokens
description: Long-lived credentials for devices and integrations.
---

# Service tokens

Service tokens are long-lived credentials for service-to-service access
(e.g., printer drivers, barcode readers). They are separate from user JWT
auth and are meant for system integrations.

A token is a password for a program or a device. When it leaks or is no longer needed, you turn it off without
changing anyone's password.

## Create a token in the browser

1. Open **Settings → Service tokens** and enter a name that says what it is for, e.g. *Label printer in the lab*.
2. Tick only what it needs, e.g. **KiCad read-only**.
3. Click **Create token** and copy it. It is shown only once.

![Form for a new service token](../../img/service-token.webp)

Under **Your tokens** you see when each was last used and can deactivate it. For KiCad and AI assistants use
**Settings → Software**, which makes the token and the configuration together.

## Why

- Provide stable authentication for devices/services without user login.
- Limit access to specific print queues and actions.
- Avoid long-running requests by using async print render jobs.

## How it works

- Token is stored hashed; raw value is shown only once on creation.
- Access is scoped via:
  - allowed print queues (per token)
  - optional scopes list (currently used: `print:render`, `mcp:read`, `mcp:write`)
- Token can expire via `expires_at`.
- A token with `mcp:write` can create its own print queue (`create_print_queue`). The queue is
  owned by the token's creator, so the token must be linked to a user; when the token is
  restricted to specific queues, the new one is added to that list.

## Headers

Use one of:

- `X-Service-Token: <token>`
- `X-Application-Key: <token>` — alias for clients that cannot set `X-Service-Token`
- `Authorization: Service <token>`

## Create a token on the server

```bash
python manage.py create_service_token "Printer A" \
  --print-list <QUEUE_UUID> \
  --scope print:render \
  --expires-in 604800
```

Notes:

- `--print-list` is repeatable; token is limited to those queues.
- `--scope` is optional, but if scopes are present the render API requires
  `print:render`.
- `--expires-in` is seconds from now; omit for no expiry.

## Current usage

- `/api/v1/print/render/` accepts service tokens.
- Service tokens can only render labels from allowed queues.
- MCP uses `mcp:read` and `mcp:write` scopes — see [MCP integration](mcp.md).

## Operational notes

- `debug_middleware` logs Authorization headers; disable it in production
  to avoid token leaks.
- Rotate tokens by creating a new one and disabling the old one.
