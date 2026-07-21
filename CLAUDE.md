# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

### Backend (`backend/`)
```bash
npm run dev     # nodemon watch mode — does NOT reload on .env changes; restart manually
node server.js  # production start
```

### Frontend (`frontend/`)
```bash
npm run dev     # Next.js dev server on http://localhost:3000 (rewrites /api/* to :3001)
npm run build   # production build → .next/
npm start       # serve the production build locally
```

### Running locally
Start backend first, then frontend. Next.js rewrites `/api/*` to `http://localhost:3001` via `BACKEND_URL`, so `NEXT_PUBLIC_API_URL` is not needed locally. Set `FRONTEND_ORIGIN=http://localhost:3000` on the backend. Nodemon only watches `.js` files — **restart the backend manually after any `.env` change**.

## Architecture

Monorepo: `backend/` (Node/Express ESM) and `frontend/` (Next.js App Router) share no code. Recommended production topology is `frontend/` on Vercel and `backend/` on a persistent Node host. `render.yaml` is retained for teams that deploy the backend, or both services, on Render.

### Auth flow

End users **do not** log into Salesforce. The chat widget is anonymous and answers generic questions with Groq. It does not query Salesforce records for anonymous visitors.

Case-specific requests return a `handoff_offer` and are handled by a live Salesforce agent in the same chat.

Live agent handoff uses Messaging for In-App and Web Custom Client (unauthenticated MIAW token).

Legacy employee PKCE login (`sfAuth.js`, `POST /api/auth/token`) remains available if a browser token is supplied, but the default UI no longer requires it.

### Chat / MCP flow

`POST /api/chat` → `backend/services/groq.js` → Groq (via `groq-sdk`). Anonymous generic chat does not initialize MCP. The manual MCP client is retained only for the legacy authenticated employee flow.

Unlike Anthropic's hosted MCP client, Groq has no built-in MCP support — `groq.js` implements the MCP client itself using Streamable-HTTP (JSON-RPC over POST):

1. **initialize** — establishes a Salesforce MCP session, returns `Mcp-Session-Id`.
2. **tools/list** — fetches available tools; definitions are cached in memory for the process lifetime (restart to refresh).
3. **Agentic loop** (up to 10 iterations):
   - Call Groq with tool definitions converted to OpenAI function format.
   - If `finish_reason === 'tool_calls'`: execute all tool calls in parallel via `tools/call` on the MCP server, push results back, repeat.
   - Otherwise: return the text content.

MCP responses may be `application/json` or `text/event-stream` (SSE) — both are handled.

Conversation history per session is kept in an in-memory `Map` — lost on backend restart.

`claude.js` is kept as a fallback — swap the import in `server.js` to switch back.

### Required Salesforce OAuth scopes

The Connected App must grant: `api`, `sfap_api`, `mcp_api`, `refresh_token`. Missing `mcp_api` causes a 403 from the MCP server.

### Authenticated user identity

`sfUserId` is injected into the system prompt on every request so the model can resolve "my cases" → `WHERE OwnerId = '<userId>'` in SOQL without asking the user.

### Live agent handoff (in-UI)

When the model returns `handoff_offer`, the frontend starts a **Messaging for In-App and Web Custom Client** session via the backend (`backend/services/miaw.js`). Agent/bot replies stream into the same chat window over SSE — no Embedded Messaging popup.

Required backend env vars: `SF_MIAW_ORG_ID`, `SF_MIAW_DEVELOPER_NAME`, `SF_MIAW_SCRT_URL`.

### Deployment constraint

Do not move the current backend wholesale into Vercel Functions without a refactor. `backend/services/miaw.js` maintains in-memory session maps and long-lived SSE connections to Salesforce SCRT, which are better suited to a persistent Node process.

## Environment variables

### Backend (`backend/.env`)
| Variable | Purpose |
|---|---|
| `GROQ_API_KEY` | Groq API key (`gsk_...`) |
| `GROQ_MODEL` | Model ID (default: `llama-3.3-70b-versatile`) |
| `SF_LOGIN_URL` | Salesforce My Domain URL (e.g. `https://yourorg.my.salesforce.com`) |
| `SF_CLIENT_ID` | Connected App consumer key |
| `SF_CLIENT_SECRET` | Connected App consumer secret — never sent to frontend |
| `SF_MCP_SERVER_URL` | Primary Salesforce MCP endpoint — **required**, no default |
| `SF_MIAW_ORG_ID` | Org ID from Custom Client code snippet |
| `SF_MIAW_DEVELOPER_NAME` | Custom Client deployment API name (`esDeveloperName`) |
| `SF_MIAW_SCRT_URL` | SCRT URL from Custom Client code snippet |
| `FRONTEND_ORIGIN` | Allowed CORS origin(s), comma-separated (default: `http://localhost:3000`) |
| `PORT` | Server port (default: `3001`) |

### Frontend (`frontend/.env`)
| Variable | Purpose |
|---|---|
| `BACKEND_URL` | Express API origin for Next.js `/api` rewrites (default: `http://localhost:3001`) |
| `NEXT_PUBLIC_API_URL` | Public API base for browser fetch/EventSource — leave empty locally to use same-origin rewrites |

## API endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Liveness check |
| `POST` | `/api/auth/token` | SF token exchange proxy (adds `client_secret`) |
| `POST` | `/api/chat` | Generic Groq chat; case requests return `{ responseType: "handoff_offer" }` |
| `POST` | `/api/agent/start` | Start in-UI MIAW Custom Client conversation |
| `POST` | `/api/agent/message` | Send a message to the live agent/bot |
| `GET` | `/api/agent/events/:sessionId` | SSE stream of agent replies/status |
| `DELETE` | `/api/agent/:sessionId` | End the MIAW conversation |
| `DELETE` | `/api/session/:sessionId` | Clear in-memory conversation history |
| `POST` | `/api/debug/mcp-probe` | Ping MCP server directly; returns raw status/headers/body |

## Git remotes

- `sfmcp` → `https://github.com/satz1213/sfAgentMCP` — **the correct remote for this codebase**
- Do not push to `https://github.com/satz1213/sfAgent` — that is a separate REST API-based project
