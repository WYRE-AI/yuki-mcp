# Yuki / Nmbrs Accounting MCP Server

MCP server for [Yuki](https://www.yuki.nl/) (rebranded **Nmbrs Accounting**) SOAP/ASMX API: administrations, contacts, ledger, archive, VAT, projects, and posting tools. Runs over stdio for local use, or as a Conduit-hosted HTTP sidecar (`ghcr.io/wyre-ai/yuki-mcp`) with per-tenant credentials on each request.

Region is a credential field (`nl` | `be`). Hosts are strictly allowlisted:

- `https://api.yukiworks.nl/ws/<Service>.asmx`
- `https://api.yukiworks.be/ws/<Service>.asmx`

There is no client/header base-URL override. NL and BE share the same protocol; data differs (VAT codes, GL schemes; **RGS is NL only**). `FiscalTable.asmx` is published on the BE host (NL returns 404 for that service).

## MSP admin setup

### 1. Create a Yuki access key

1. In Yuki / Nmbrs Accounting, open **Settings → Web services**.
2. Create an access key (Management/Backoffice role, or portal admin/accountant).
3. Copy the **access key** and the **administration ID** (company GUID).
4. Optionally note the **domain ID** for portal/domain-level keys (needed for some Contact/Archive calls).

Never commit the access key or bake it into an image.

### 2. How this server authenticates

`Authenticate(accessKey)` returns a session ID valid ~24h. The server caches it per credential identity (SHA-256 of the key material — the raw key is never stored). On expiry or auth failure it re-authenticates once. Access keys and session IDs are never logged, echoed, or returned in tool output (including SOAP faults).

### 3. Local / stdio (Cursor, Claude Desktop)

```bash
npm ci && npm run build
YUKI_ACCESS_KEY=... YUKI_ADMINISTRATION_ID=... YUKI_REGION=nl node dist/index.js
```

```json
{
  "mcpServers": {
    "yuki": {
      "command": "node",
      "args": ["/path/to/yuki-mcp/dist/index.js"],
      "env": {
        "YUKI_ACCESS_KEY": "<access-key>",
        "YUKI_ADMINISTRATION_ID": "<administration-guid>",
        "YUKI_REGION": "nl"
      }
    }
  }
}
```

### 4. Conduit / container (gateway mode)

```bash
export CONDUIT_S2S_SECRET="$(openssl rand -hex 32)"
docker compose up --build
```

Image: `ghcr.io/wyre-ai/yuki-mcp`. Defaults: `AUTH_MODE=gateway`, `MCP_TRANSPORT=http`, admin tools off (`YUKI_TOOL_TIERS=read,write`).

Every `POST /mcp` must carry:

| Header | Purpose |
| --- | --- |
| `X-Gateway-S2S` | Conduit HMAC proof (`t=<unix>,v1=<hex>`), signed with `CONDUIT_S2S_SECRET` |
| `X-Yuki-Access-Key` | Tenant access key |
| `X-Yuki-Administration-Id` | Tenant administration GUID |
| `X-Yuki-Region` | `nl` (default) or `be` |
| `X-Yuki-Domain-Id` (optional) | Domain GUID for portal keys |
| `X-Conduit-Tool-Tiers` (optional) | Narrow tiers for this request only |

`GET /health` is unauthenticated liveness and reads no credentials.

## Tool tiers

Declared source of truth: [`yuki-jev-tiers.json`](yuki-jev-tiers.json).

| Tier | Count | Default | Contents |
| --- | --- | --- | --- |
| `read` | 33 | on | Administrations, contacts, ledger, archive, VAT, projects, backoffice reads |
| `write` | 3 | on | `yuki_update_contact`, `yuki_upload_document`, `yuki_create_project` |
| `admin` | 4 | **off** | `yuki_create_sales_invoice`, `yuki_post_journal_entry`, `yuki_import_petty_cash`, `yuki_update_domain_functions` |

Ledger-posting tools stay **admin** (stricter than a write classification). Set `YUKI_TOOL_TIERS=read,write,admin` to enable them. Every admin call also requires `"confirm": true`. `X-Conduit-Tool-Tiers` can only **narrow** the configured set.

**Administration / domain scope:** write and admin tools are **pinned** to the credential’s `X-Yuki-Administration-Id` / `X-Yuki-Domain-Id` (or env equivalents). Caller overrides that do not exactly match are refused. The access key’s Yuki permissions remain the outer boundary for read tools that still accept an optional domain/admin argument.

## Rate limits and size caps

Yuki documents **1,000 SOAP calls/day per domain** (paid add-ons raise this). This server enforces a per-credential daily budget (`YUKI_DAILY_CALL_BUDGET`, default 1000) and concurrency cap (`YUKI_MAX_CONCURRENCY`, default 4). Exhaustion returns a clear budget error; **there are no automatic retries** that would burn quota. Session and budget maps are LRU-capped at 50k identities.

Upstream SOAP response bodies are capped (~10 MB via `YUKI_MAX_UPSTREAM_BYTES`). **Document uploads** (`yuki_upload_document`) are capped at **~750 KiB decoded** because the MCP HTTP JSON body cap is **1 MiB** — the schema/description match that limit (not 10 MB). Allowlisted types: PDF, PNG, JPEG, TIFF, XML, CSV, XLSX, DOCX (extension + magic bytes). Contact lists use `pageNumber` (100 per page). Other tools expose date ranges / `modifiedAfter` / `numberOfRecords` with sane maxima.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `YUKI_ACCESS_KEY` | none | Access key (stdio, or HTTP with `AUTH_MODE=env`) |
| `YUKI_ADMINISTRATION_ID` | none | Administration GUID |
| `YUKI_REGION` | `nl` | `nl` or `be` |
| `YUKI_DOMAIN_ID` | none | Optional domain GUID |
| `YUKI_TOOL_TIERS` | `read,write` | Tiers to expose |
| `YUKI_DAILY_CALL_BUDGET` | `1000` | Per-credential daily SOAP call cap |
| `YUKI_MAX_CONCURRENCY` | `4` | Per-credential in-flight SOAP calls |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` |
| `AUTH_MODE` | `env` | `gateway` takes credentials only from `X-Yuki-*` |
| `CONDUIT_S2S_SECRET` | none | Required for HTTP (≥ 32 chars; placeholders refused) |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` | `127.0.0.1` / `8080` | Bind address (image uses `0.0.0.0`) |
| `MCP_ALLOW_INSECURE_DEV` | unset | `1` allows HTTP without S2S, loopback only; refused in production |
| `YUKI_ALLOW_HOST_OVERRIDE` | unset | Local mocks only; refused in production / non-loopback |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

See [`.env.example`](.env.example).

## Security notes

- **Fail-closed HTTP startup.** Empty/placeholder `CONDUIT_S2S_SECRET` refuses to listen. `AUTH_MODE=env` also refuses missing Yuki credentials.
- **Request-scoped credentials.** Gateway keys live in `AsyncLocalStorage` for one stateless request; nothing is written to `process.env`.
- **Host allowlist.** Production traffic only goes to `api.yukiworks.nl` / `api.yukiworks.be`. Redirects are never followed.
- **Safe XML.** Request values are escaped; responses are parsed with entity expansion and DTDs disabled (no XXE).
- **Output hygiene.** Responses are redacted (access key + session ID) before truncation.

## Development

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run smoke:stdio
```

Unit tests mock SOAP and need no network. Live smoke against a real Yuki test domain is **PENDING** (no test domain yet — request via integrations@yuki.be).

## Verifying the image

Release images on `ghcr.io/wyre-ai/yuki-mcp` are signed with
[cosign](https://docs.sigstore.dev/cosign/overview/) keyless signing (Sigstore,
GitHub OIDC) by the shared
[release workflow](https://github.com/WYRE-AI/reusable-workflows#verifying-the-image).
Releases published before signing was turned on are not signed.

**cosign v3 or later is required.** Images are signed with cosign v3, which uses
the new Sigstore bundle format; cosign v2 does not find the signature.

Resolve the tag to a digest, then verify the digest:

```bash
IMAGE=ghcr.io/wyre-ai/yuki-mcp
DIGEST=$(docker buildx imagetools inspect "$IMAGE:latest" --format '{{json .Manifest.Digest}}' | tr -d '"')

cosign verify "$IMAGE@$DIGEST" \
  --certificate-identity-regexp '^https://github\.com/WYRE-AI/reusable-workflows/\.github/workflows/mcp-server-release\.yml@.+$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository WYRE-AI/yuki-mcp \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-trigger push
```

Deploy by the `@sha256:...` digest, not a tag. Each release's workflow summary
prints the digest and this command with the values filled in.

## License

[MIT](LICENSE)
