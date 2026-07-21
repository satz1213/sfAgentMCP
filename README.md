# Salesforce AI Support Chat

An anonymous website support widget that answers general questions with Groq and transfers Salesforce case-specific requests to a live Salesforce agent without opening a separate chat window.

## What the application does

- Opens as a floating chat widget; end users do not log in to Salesforce.
- Uses a Groq-hosted LLM to answer general questions.
- Uses conversation context to distinguish general Salesforce questions from requests about a real Salesforce case.
- Automatically starts a Salesforce Messaging for In-App and Web (MIAW) session for case-specific requests.
- Keeps AI, customer, bot, and live-agent messages in the same React chat thread.
- Displays routing state, estimated wait time, agent join/leave events, typing indicators, errors, and conversation completion.
- Retains an optional legacy authenticated employee path that can access Salesforce MCP tools.

## Routing behavior

The anonymous assistant does not query Salesforce records.

Examples handled by the AI:

- “What is a Salesforce case?”
- “How do I create a case in Salesforce?”
- “What does case status mean?”
- “I opened a Salesforce case yesterday.”
- General product, technical, or support-process questions.

Examples transferred to a live Salesforce agent:

- “What is the status of my case?”
- “Who owns my Salesforce ticket?”
- “Show the details for case 00012345.”
- A contextual follow-up such as “Who owns it?” after the user established that “it” is their Salesforce case.

`backend/services/groq.js` combines:

1. A narrow deterministic check for unmistakably record-specific requests.
2. LLM classification using the full conversation history for ambiguous or contextual requests.

This avoids transferring merely because a message contains words such as “Salesforce,” “case,” or “ticket.”

## Architecture

```mermaid
flowchart LR
    U[Website visitor] -->|opens widget| F[Next.js frontend]
    F -->|POST /api/chat| B[Node.js + Express backend]
    B --> R{Request type}
    R -->|General question| G[Groq LLM]
    G -->|answer| B
    B -->|answer| F
    R -->|Specific Salesforce case| H[Handoff response]
    H -->|POST /api/agent/start| M[MIAW Custom Client service]
    M -->|unauthenticated token + conversation| S[Salesforce SCRT]
    S -->|routes conversation| A[Salesforce bot / live agent]
    A -->|Salesforce SSE events| M
    M -->|application SSE| F
    F -->|POST /api/agent/message| M
```

### Main layers

**Frontend**

- Next.js App Router application with client-side chat widget.
- Floating support widget and in-thread live-agent experience.
- Uses `EventSource` to receive agent messages and status events.
- Renders assistant markdown with `react-markdown`.
- Local development runs over HTTPS.

**Backend**

- Express API server using ES modules.
- Calls Groq for generic conversation and contextual routing.
- Maintains AI conversation history in memory.
- Manages MIAW access tokens, conversations, outbound messages, and Salesforce event streams.
- Converts Salesforce SCRT events into simpler frontend SSE events.

**Salesforce**

- Messaging for In-App and Web Custom Client supplies anonymous messaging tokens.
- Salesforce routing assigns the conversation to a bot or live agent.
- The Salesforce SCRT event stream supplies messages and routing events.
- MCP remains available only for the optional legacy authenticated employee flow.

## Request flows

### General AI question

```mermaid
sequenceDiagram
    participant User
    participant UI as React widget
    participant API as Express API
    participant Groq

    User->>UI: Ask a general question
    UI->>API: POST /api/chat
    API->>Groq: Prompt + session history
    Groq-->>API: final_answer
    API-->>UI: responseType=answer
    UI-->>User: Render answer
```

### Salesforce case handoff

```mermaid
sequenceDiagram
    participant User
    participant UI as React widget
    participant API as Express API
    participant MIAW as Salesforce MIAW/SCRT
    participant Agent as Salesforce agent

    User->>UI: Ask about a specific case
    UI->>API: POST /api/chat
    API-->>UI: responseType=handoff_offer
    UI->>API: POST /api/agent/start
    API->>MIAW: Mint anonymous token
    API->>MIAW: Create conversation
    API->>MIAW: Open Salesforce SSE stream
    UI->>API: GET /api/agent/events/:sessionId
    MIAW-->>API: Routing and participant events
    API-->>UI: agent_status events
    Agent-->>MIAW: Agent message
    MIAW-->>API: Conversation message
    API-->>UI: agent_message event
    UI-->>User: Render agent reply in same thread
```

## Repository structure

```text
.
├── backend/
│   ├── server.js                    Express routes and application startup
│   ├── services/
│   │   ├── groq.js                  AI chat, context routing, legacy MCP client
│   │   ├── miaw.js                  Salesforce Custom Client REST + SSE
│   │   ├── claude.js                Optional legacy LLM fallback
│   │   └── gemini.js                Optional legacy LLM implementation
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── app/
│   │   ├── layout.jsx               Root layout and metadata
│   │   ├── page.jsx                 Home page
│   │   └── globals.css              Widget and page styling
│   ├── components/
│   │   ├── SupportWidget.jsx        Widget state, AI calls, handoff, agent SSE
│   │   ├── ChatWindow.jsx           Message list and typing indicator
│   │   ├── InputBar.jsx             User message input
│   │   └── Message.jsx              AI, customer, agent, and status bubbles
│   ├── lib/
│   │   └── api.js                   API base URL helper
│   ├── next.config.mjs              /api rewrites to Express backend
│   ├── .env.example
│   └── package.json
├── render.yaml                      Render deployment blueprint
└── CLAUDE.md                        Repository guidance for coding agents
```

## API

### `GET /health`

Returns backend liveness:

```json
{ "status": "ok" }
```

### `POST /api/chat`

Request:

```json
{
  "sessionId": "session_...",
  "message": "What is the status of my case?"
}
```

General answer:

```json
{
  "reply": "A general response...",
  "responseType": "answer"
}
```

Case-specific response:

```json
{
  "reply": "I’m connecting you with a live agent...",
  "responseType": "handoff_offer",
  "handoffReason": "Case-related information requires a Salesforce agent"
}
```

The frontend automatically starts MIAW when it receives `handoff_offer`.

### `POST /api/agent/start`

Starts a Salesforce conversation for the supplied `sessionId`.

### `POST /api/agent/message`

Sends the customer’s message to the active MIAW conversation.

```json
{
  "sessionId": "session_...",
  "message": "Hello"
}
```

### `GET /api/agent/events/:sessionId`

Application SSE stream consumed by the React `EventSource`.

Frontend event types:

- `agent_message`: agent or bot text.
- `agent_status`: connected, waiting, joined, typing, left, routing failure, or ended.
- `agent_error`: stream or Salesforce communication failure.

### `DELETE /api/agent/:sessionId`

Ends the active Salesforce conversation.

### `DELETE /api/session/:sessionId`

Clears AI history and ends any associated live-agent session.

### Legacy endpoints

- `POST /api/auth/token`: Salesforce OAuth token exchange proxy.
- `POST /api/debug/mcp-probe`: diagnostic Salesforce MCP initialization request.

These are not required by the default anonymous widget flow.

## Environment configuration

Copy the example files:

```bash
copy backend\.env.example backend\.env
copy frontend\.env.example frontend\.env
```

On macOS/Linux, use `cp` instead of `copy`.

### Required backend variables

- `GROQ_API_KEY`: Groq API key.
- `GROQ_MODEL`: Groq model ID; defaults to `llama-3.3-70b-versatile`.
- `SF_MIAW_ORG_ID`: Salesforce organization ID from the Custom Client snippet.
- `SF_MIAW_DEVELOPER_NAME`: Embedded Service Deployment API/developer name.
- `SF_MIAW_SCRT_URL`: Salesforce SCRT host, such as `https://yourorg.my.salesforce-scrt.com`.
- `FRONTEND_ORIGIN`: exact allowed browser origin, including protocol and port.
- `PORT`: backend port; defaults to `3001`.

### Optional legacy backend variables

- `SF_LOGIN_URL`
- `SF_CLIENT_ID`
- `SF_CLIENT_SECRET`
- `SF_MCP_SERVER_URL`
- `SF_MCP_METADATA_URL`

They support token exchange and the authenticated employee MCP path; anonymous chat does not use them.

### Frontend variables

- `BACKEND_URL`: Express API origin for Next.js `/api` rewrites (default `http://localhost:3001`).
- `NEXT_PUBLIC_API_URL`: browser-visible backend origin. Leave empty locally because Next.js rewrites `/api`. For Vercel + separate backend hosting, set this to the public backend URL so browser fetch and `EventSource` requests go directly to the backend.

Never commit populated `.env` files or expose backend Salesforce/Groq secrets through `NEXT_PUBLIC_*` variables except values that are intentionally safe for the browser.

## Salesforce setup

1. In Salesforce Setup, create or activate a Messaging for In-App and Web deployment.
2. Enable the Custom Client option and obtain:
   - Organization ID.
   - Embedded Service developer name.
   - SCRT URL.
3. Configure routing to the required queue, bot, or Omni-Channel flow.
4. Ensure agents have the required Messaging/Omni-Channel permissions and are available in the assigned presence status.
5. Add the frontend origin to the relevant Salesforce CORS and Trusted URL configuration.
6. Put the three Custom Client values into the backend environment.
7. Restart the backend after changing `.env`; nodemon does not reload environment changes reliably.

The active custom-client implementation does not launch Salesforce’s standard Embedded Messaging popup.

## Local development

Prerequisites:

- Node.js 18 or newer.
- npm.
- Groq API access.
- A configured Salesforce MIAW Custom Client deployment for live handoff.

Install dependencies:

```bash
cd backend
npm install

cd ../frontend
npm install
```

Start the backend:

```bash
cd backend
npm run dev
```

Start the frontend in another terminal:

```bash
cd frontend
npm run dev
```

Open:

```text
http://localhost:3000/
```

Next.js rewrites `/api/*` to `http://localhost:3001` using `BACKEND_URL`. Set `FRONTEND_ORIGIN=http://localhost:3000` on the backend.

Production frontend validation:

```bash
cd frontend
npm run build
```

Backend syntax validation:

```bash
cd backend
node --check server.js
node --check services/groq.js
node --check services/miaw.js
```

## Live-agent event mapping

`backend/services/miaw.js` maps Salesforce events into stable UI states:

- `RoutingResult` success → `waiting_for_agent`, optionally with estimated wait seconds.
- `RoutingResult` failure → `routing_failed`.
- `ParticipantChanged` agent added → `agent_joined`.
- `ParticipantChanged` agent removed → `agent_left`.
- `TypingStartedIndicator` → `agent_typing`.
- `TypingStoppedIndicator` → `agent_typing_stopped`.
- `SessionStatusChanged` ended/closed/inactive → `ended`.
- Agent, bot, or system message payload → `agent_message`.

The frontend deduplicates displayed status notices by a status key and keeps the Salesforce event stream open while live support is active.

## Security and privacy boundaries

- Anonymous visitors cannot query Salesforce records through the AI path.
- Case-specific requests are delegated to Salesforce’s MIAW conversation and routing controls.
- Groq receives anonymous chat messages used for generic responses and routing decisions.
- Salesforce receives messages sent after live handoff starts.
- Backend secrets remain server-side.
- CORS allows only `FRONTEND_ORIGIN`.
- No application database is used.
- AI and MIAW session state is process memory and is deleted when the process restarts or the session is explicitly cleared.

For production, also apply rate limiting, request-size limits, abuse protection, log redaction, retention policies, monitoring, and a user-facing privacy notice.

## Deployment

### Recommended production topology

Use a hybrid deployment:

- `frontend/` on **Vercel**
- `backend/` on a persistent Node host such as **Render**, **Railway**, **Fly.io**, **Azure App Service**, or **AWS**

This is the preferred setup because the backend keeps in-memory chat/MIAW session state and manages long-lived SSE connections to Salesforce. That is a better fit for a persistent Node process than Vercel Functions.

### Frontend on Vercel

Deploy `frontend/` as the Vercel project root.

Set these Vercel environment variables:

- `BACKEND_URL=https://your-backend-host.example.com`
- `NEXT_PUBLIC_API_URL=https://your-backend-host.example.com`

Notes:

- `frontend/vercel.json` declares the Next.js framework explicitly.
- `BACKEND_URL` is used by Next.js rewrites for same-origin `/api/*` requests.
- `NEXT_PUBLIC_API_URL` is recommended in production so browser-side `fetch()` and `EventSource` traffic target the backend directly.

### Backend on Render

1. Push this repo to GitHub.
2. In [Render](https://render.com), create a **Blueprint** from `render.yaml`, or create a **Web Service** manually:
   - Root directory: `backend`
   - Build command: `npm install`
   - Start command: `npm start`
   - Health check path: `/health`
3. Set these environment variables on the backend service:

| Variable | Example |
|---|---|
| `NODE_ENV` | `production` |
| `GROQ_API_KEY` | `gsk_...` |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` |
| `SF_MIAW_ORG_ID` | `00D...` |
| `SF_MIAW_DEVELOPER_NAME` | `MIAW_Custom_Client` |
| `SF_MIAW_SCRT_URL` | `https://yourorg.my.salesforce-scrt.com` |
| `FRONTEND_ORIGIN` | `https://your-app.vercel.app,https://your-app-git-main-yourteam.vercel.app` |

4. Deploy and verify `https://your-backend.onrender.com/health` returns `{ "status": "ok" }`.
5. In Vercel, set:
   - `BACKEND_URL=https://your-backend.onrender.com`
   - `NEXT_PUBLIC_API_URL=https://your-backend.onrender.com`
6. Redeploy the Vercel frontend so browser `fetch()` and `EventSource` calls target the backend directly.

Notes:

- `FRONTEND_ORIGIN` accepts comma-separated origins. Include your Vercel production URL and any preview URLs you need for testing.
- Render free-tier services sleep after inactivity. That will drop active MIAW/SSE sessions. Use a paid instance for reliable live-agent handoff.
- Optional Salesforce OAuth/MCP variables (`SF_LOGIN_URL`, `SF_CLIENT_ID`, `SF_CLIENT_SECRET`, `SF_MCP_SERVER_URL`) are only needed for the legacy authenticated employee flow.

### Backend on Railway

`railway.toml` at the repo root is configured for the `backend/` service. Create a Railway project, point it at this repo, set the service root to `backend`, and add the same environment variables as above.

### Backend on another Node host

`render.yaml` defines a Render-friendly backend service at `backend/`.

Set these backend secrets:

- `GROQ_API_KEY`
- `GROQ_MODEL`
- `SF_MIAW_ORG_ID`
- `SF_MIAW_DEVELOPER_NAME`
- `SF_MIAW_SCRT_URL`
- `FRONTEND_ORIGIN=https://your-vercel-app.vercel.app`

If the optional authenticated employee/MCP flow is deployed, also configure:

- `SF_LOGIN_URL`
- `SF_CLIENT_ID`
- `SF_CLIENT_SECRET`
- `SF_MCP_SERVER_URL`
- `SF_MCP_METADATA_URL`

### Render blueprint note

`render.yaml` still contains both frontend and backend service definitions for teams that prefer Render for both. If you use Vercel for the frontend, deploy only the backend portion to Render and ignore the frontend service there.

## Operational limitations

- Conversation and agent-session state is in memory; a backend restart loses active sessions.
- Multiple backend instances require sticky routing or a shared session/event architecture.
- No automated test suite is currently configured.
- Routing accuracy depends partly on the configured Groq model and prompt.
- The frontend module creates one session ID per page load.
- MIAW availability depends on Salesforce routing, agent presence, deployment configuration, and SCRT connectivity.

## Troubleshooting

**Frontend does not open**

- Confirm Next.js is running and open `http://localhost:3000`.

**Backend requests fail**

- Check `http://localhost:3001/health`.
- Confirm `GROQ_API_KEY` and `FRONTEND_ORIGIN`.
- Restart the backend after environment changes.

**Case question does not transfer**

- Inspect the `/api/chat` response for `responseType: "handoff_offer"`.
- Review the routing prompt and high-confidence matcher in `backend/services/groq.js`.

**Agent never joins**

- Confirm all `SF_MIAW_*` variables.
- Verify the Salesforce deployment is active and routed to an available queue/bot.
- Check backend logs for `RoutingResult` or `routing_failed`.

**Agent messages do not appear**

- Confirm `/api/agent/events/:sessionId` remains connected.
- Check backend logs for `[miaw]` events.
- Verify Salesforce event payloads still contain supported conversation-entry fields.

## Current design decision

The application intentionally favors privacy over anonymous self-service record lookup:

- General information stays with the AI.
- Actual Salesforce case data stays inside the Salesforce live-agent channel.
- Anonymous visitors never receive direct Salesforce record access through the LLM.
