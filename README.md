<div align="center">

# TripMate AI — Multi-Agent Travel Planner

Plan practical trips with supervisor routing, live specialist research, human-in-the-loop review, and a polished conversational interface.

![Python](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.136.3-009688?logo=fastapi&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-1.2.2-1C3C3C)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Checkpointing-4169E1?logo=postgresql&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-openai/gpt--oss--120b-F55036)
![MCP](https://img.shields.io/badge/MCP-Integrated-6B7280)
![License](https://img.shields.io/badge/License-MIT-green.svg)

[Overview](#overview) • [Features](#features) • [Architecture](#architecture) • [Frontend](#frontend) • [Setup](#setup) • [API](#api-reference)

</div>

---

## Overview

TripMate AI is a FastAPI and LangGraph travel-planning application. A user submits a natural-language request, the supervisor applies an input guardrail and extracts trip constraints, specialist agents collect relevant research, and an itinerary is produced for human review.

The application now exposes:

- A clean full-screen landing page at `/`.
- A separate chat workspace opened by **Talk to Travel Agent**.
- Dynamic agent routing and live execution progress.
- Human approval or revision feedback for itinerary drafts.
- PostgreSQL-backed LangGraph checkpoints by thread ID.
- Legacy synchronous JSON API routes and newer SSE streaming routes.

## Features

### Agent workflow

- **Supervisor / Guardrail Agent**: Checks whether the request is travel-related, extracts destination, origin, duration, budget, style, and preferences, then selects only relevant specialists.
- **Flight Agent**: Uses the AviationStack MCP tools for airport and live flight-status information. It does not guarantee ticket prices or availability.
- **Hotel Agent**: Uses Tavily MCP to research hotels and neighborhoods.
- **Weather Agent**: Uses a custom FastMCP OpenWeather server for current conditions and forecast information.
- **Budget Agent**: Produces estimated cost categories, affordability checks, risks, and saving suggestions.
- **Itinerary Agent**: Creates a practical day-by-day draft from the selected specialist results.
- **Human Approval (HITL)**: Pauses the graph for approval or revision feedback before producing the final answer.
- **Final Agent**: Applies approval or revision feedback and formats the final travel response.

### Frontend experience

- Separate landing and chat views.
- Minimal centered chat welcome state: **“Where are we going next?”**
- 220 px desktop sidebar that collapses into a mobile drawer.
- Pastel category navigation for stays, flights, weather, budget, and trips.
- Dedicated Agents page with every agent and its responsibility.
- Fixed bottom prompt composer with auto-expanding input and quick detail chips.
- Independent, overflow-safe chat scrolling with automatic bottom-follow behavior.
- Collapsible coding-assistant-style **Agent thinking & execution steps** trace.
- Live guardrail, supervisor, specialist, itinerary, approval, and final-agent statuses.
- A single primary draft/final itinerary card.
- Specialist data kept behind a closed **View specialist research** disclosure.
- Safe Markdown rendering for strings, arrays, and structured values.
- Copy, save, PDF download, approval, revision feedback, and new-trip actions.

### Reliability and API behavior

- Existing synchronous JSON endpoints remain available.
- New server-sent-event endpoints provide live workflow progress.
- LangGraph custom stream events are emitted by guardrail, supervisor, specialist, approval, and final-agent stages.
- Array/object Markdown inputs are normalized before rendering.
- Agent and final-state data is safely bounded before entering prompts and checkpoints.
- PostgreSQL checkpoints preserve active itinerary threads across pauses and resumes.
- Groq rate-limit responses use bounded retry handling where available.

## Architecture

```mermaid
flowchart LR
    User[User] --> Landing[Landing page GET /]
    Landing --> Chat[Chat workspace]
    Chat -->|POST SSE| TravelStream[/api/travel/stream]
    Chat -->|POST JSON| TravelJSON[/api/travel]

    TravelStream --> Supervisor[Supervisor + guardrail]
    TravelJSON --> Supervisor

    Supervisor -->|blocked| Blocked[Guardrail response]
    Supervisor -->|selected agents| Router[Dynamic LangGraph router]

    Router --> Flight[Flight agent]
    Router --> Hotel[Hotel agent]
    Router --> Weather[Weather agent]
    Router --> Budget[Budget agent]

    Flight --> Itinerary[Itinerary agent]
    Hotel --> Itinerary
    Weather --> Itinerary
    Budget --> Itinerary

    Itinerary --> HITL[Human approval interrupt]
    HITL -->|approve or feedback| Final[Final agent]
    Blocked --> End((END))
    Final --> End

    subgraph ExternalData[MCP and external services]
        Aviation[AviationStack MCP]
        Tavily[Tavily MCP]
        OpenWeather[Custom FastMCP weather server]
        Groq[Groq openai/gpt-oss-120b]
    end

    Flight -.-> Aviation
    Hotel -.-> Tavily
    Weather -.-> OpenWeather
    Supervisor -.-> Groq
    Budget -.-> Groq
    Itinerary -.-> Groq
    Final -.-> Groq

    DB[(PostgreSQL\nPostgresSaver)] -.->|thread checkpoints| Supervisor
    DB -.->|resume state| HITL
```

### Agent graph

| Node | Responsibility | Main state |
| --- | --- | --- |
| `supervisor` | Runs guardrail validation and supervisor planning | `guardrail_allowed`, `guardrail_reason`, `selected_agents`, `trip_constraints`, `supervisor_reasoning` |
| `guardrail_blocked` | Returns a clear response for blocked requests | `final_response`, `messages` |
| `flight_agent` | Resolves route/airport and live flight-status context | `flight_results` |
| `hotel_agent` | Searches accommodation and neighborhood options | `hotel_results` |
| `weather_agent` | Finds current weather and forecast guidance | `weather_results` |
| `budget_agent` | Estimates affordability and cost risks | `budget_results` |
| `itinerary_agent` | Creates the reviewable draft itinerary | `itinerary`, `approval_request` |
| `human_approval` | Pauses with LangGraph `interrupt()` | `approved`, `human_feedback` |
| `final_agent` | Polishes the approved draft or applies revision feedback | `final_response` |

The supervisor always includes `itinerary_agent` in the final route. Specialist routing is dynamic: only selected agents run. The graph pauses after the draft itinerary and resumes through the approval endpoints.

### SSE progress events

The streaming endpoints emit custom JSON events with names such as:

- `workflow_started`
- `stage_started`
- `stage_completed`
- `agent_started`
- `agent_completed`
- `agent_failed`

The browser updates the execution trace incrementally and receives the final serialized graph state through an SSE `result` event.

## Frontend

### Landing view

`GET /` renders a full-bleed, two-view interface with:

- Minimal TripMate navbar.
- “Travel that gets you.” hero.
- **Talk to Travel Agent** action.
- No sidebar, composer, starter cards, or chat results.

### Chat workspace

The chat view uses a 220 px sidebar on desktop and a drawer on mobile. It contains:

- Home, Chats, Trips, Agents, Explore, and Saved navigation.
- A new-trip action.
- Pastel Stays, Flights, Weather, Budget, and Trips category pills.
- A minimal empty greeting.
- A floating glass-style prompt composer.
- Live execution trace and final content.

The workspace keeps the chat thread scrollable within the viewport and reserves clearance for the floating composer. It follows new content by default while allowing the user to scroll upward to read earlier steps.

### Single-plan rendering

The UI renders one primary card:

- A draft itinerary before approval.
- The approved or revised final itinerary after HITL.

Flights, hotels, weather, and budget remain in an optional collapsed `details` disclosure. The UI does not add a second day-by-day itinerary card below the final answer.

Markdown rendering normalizes:

- Strings
- Arrays
- Numbers and booleans
- Objects with `markdown`, `text`, `content`, `answer`, `itinerary`, `output`, or `result`
- Generic object fields

This prevents raw array/object input from being passed directly to the `marked` parser.

## Tech Stack

| Layer | Technologies |
| --- | --- |
| Application | FastAPI, Uvicorn, Jinja2, Pydantic |
| Workflow | LangGraph, LangChain |
| LLM | Groq, `openai/gpt-oss-120b` |
| MCP | `langchain-mcp-adapters`, MCP Python SDK |
| External research | Tavily MCP, AviationStack MCP, OpenWeather FastMCP server |
| Checkpoint database | PostgreSQL, Psycopg, `langgraph-checkpoint-postgres` |
| Frontend | HTML, CSS, vanilla JavaScript, Marked, html2pdf.js |
| Configuration | `python-dotenv`, `certifi` |

See `requirements.txt` for pinned versions.

## Project Structure

```text
.
├── app.py                         # FastAPI routes and SSE response transport
├── backend.py                     # LangGraph workflow, agents, checkpointer, state
├── mcp_client.py                  # Tavily, AviationStack, and weather MCP clients
├── custom_weather_mcp_server.py   # FastMCP OpenWeather server
├── test.py                        # MCP integration smoke entry point
├── mcp_client_test.py
├── requirements.txt
├── README.md
├── LICENSE
├── static/
│   ├── script.js                  # View routing, SSE, trace, HITL, and rendering
│   └── style.css                  # Landing, chat, agents, trace, and responsive UI
└── templates/
    └── index.html                 # Jinja2 landing, chat, sidebar, and agent markup
```

## Setup

### Prerequisites

- Python 3.10 or newer.
- PostgreSQL reachable from the server environment.
- Groq API key.
- Tavily API key.
- AviationStack API key.
- OpenWeather API key.
- `uvx` on `PATH` for the AviationStack stdio MCP package.

Install `uv` if `uvx` is not available:

```powershell
pip install uv
```

### Installation

1. Clone the repository:

   ```bash
   git clone <repository-url>
   cd TripBuddy-AI-A-Multi-Agent-Travel-Planner-with-LangGraph
   ```

2. Create and activate a virtual environment.

   **Windows PowerShell**

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```

   **Windows Conda**

   ```powershell
   conda create -n travel python=3.11
   conda activate travel
   ```

   **macOS/Linux**

   ```bash
   python -m venv .venv
   source .venv/bin/activate
   ```

3. Install dependencies:

   ```bash
   pip install -r requirements.txt
   ```

4. Create `.env` in the project root:

   ```dotenv
   GROQ_API_KEY=your_groq_api_key
   TAVILY_API_KEY=your_tavily_api_key
   AVIATION_STACK_API_KEY=your_aviationstack_api_key
   OPENWEATHER_API_KEY=your_openweather_api_key
   DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE
   DEFAULT_ORIGIN_IATA=DAC
   ```

   `AVIATIONSTACK_API_KEY` is also supported as an alternate environment-variable name.

   `DATABASE_URL` may point to Render PostgreSQL or any reachable PostgreSQL database. The application appends `sslmode=require` when no SSL mode is present.

   `DEFAULT_ORIGIN_IATA` is optional and defaults to `DAC`.

   Keep `.env` private and do not commit credentials.

5. Start the server:

   ```powershell
   python app.py
   ```

   Or:

   ```bash
   uvicorn app:app --host 127.0.0.1 --port 8000 --reload
   ```

6. Open [http://127.0.0.1:8000](http://127.0.0.1:8000).

The PostgreSQL connection and LangGraph checkpointer tables initialize when `backend.py` loads. The database must be reachable before the application starts.

## API Reference

### `GET /`

Returns the Jinja2 landing and chat interface.

### `GET /health`

Returns application health and enabled feature names.

```json
{
  "status": "ok",
  "message": "TripMate AI API is running",
  "features": [
    "supervisor_agent",
    "input_guardrail",
    "human_in_the_loop"
  ]
}
```

### `POST /api/travel`

Starts or continues a travel-planning thread synchronously.

**Request**

```json
{
  "message": "Plan a 5-day trip to Tokyo from Dhaka under $2,000.",
  "thread_id": "user_example-thread"
}
```

`message` is required. `thread_id` is optional; if omitted, the server creates `user_<uuid>`.

**Response**

```json
{
  "success": true,
  "thread_id": "user_example-thread",
  "answer": "Reviewable draft or final itinerary",
  "requires_approval": true,
  "approval_request": "Please review the draft...",
  "flight_results": "...",
  "hotel_results": "...",
  "weather_results": "...",
  "budget_results": "...",
  "itinerary": "...",
  "selected_agents": [
    "flight_agent",
    "hotel_agent",
    "weather_agent",
    "budget_agent",
    "itinerary_agent"
  ],
  "trip_constraints": {
    "destination": "Tokyo",
    "origin": "Dhaka",
    "duration": "5 days",
    "budget": "$2,000",
    "travel_style": "",
    "special_preferences": []
  },
  "supervisor_reasoning": "...",
  "guardrail_allowed": true,
  "guardrail_reason": "",
  "approved": null,
  "human_feedback": "",
  "llm_calls": 5
}
```

Empty messages return `400`. Pydantic validation errors return `422`. Processing failures return `500` with `success: false` and an `error` string.

**Example**

```bash
curl -X POST http://127.0.0.1:8000/api/travel \
  -H "Content-Type: application/json" \
  -d '{"message":"Plan a 5-day trip to Tokyo from Dhaka with hotels and sightseeing."}'
```

### `POST /api/travel/stream`

Starts or continues a travel thread and streams live LangGraph progress plus the final result.

This endpoint uses `text/event-stream`. SSE event payloads contain:

- `progress`: `{ "type": "...", "agent": "...", "stage": "...", ... }`
- `result`: serialized travel data
- `error`: `{ "error": "..." }`

Example fetch usage:

```javascript
const response = await fetch("/api/travel/stream", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    message: "Plan a 3-day trip to Lonavla",
    thread_id: null
  })
});
```

The existing browser implementation reads the stream with `ReadableStream`, updates individual trace steps, and uses the `result` event to render the draft and approval card.

### `POST /api/travel/approve`

Resumes a paused LangGraph thread synchronously.

**Request**

```json
{
  "thread_id": "user_example-thread",
  "approved": true,
  "feedback": ""
}
```

Set `approved` to `false` and provide `feedback` to request revisions.

### `POST /api/travel/approve/stream`

Resumes a paused thread with live SSE progress and returns the final result through a `result` event.

```json
{
  "thread_id": "user_example-thread",
  "approved": false,
  "feedback": "Use a cheaper hotel and add one less transfer."
}
```

Requesting changes without feedback returns `400`.

## MCP Smoke Test

Use the MCP integration entry point:

```bash
python test.py
```

This invokes `get_all_tools()` and helps verify MCP server discovery and tool loading.

> [!NOTE]
> Live flight and lodging results depend on the configured providers and upstream availability. Estimates are not booking guarantees. Weather and travel details should be checked again before departure.

## Frontend Validation Checklist

- `/` shows only the landing experience.
- **Talk to Travel Agent** opens `#chat`.
- **Agents** opens the dedicated agents view.
- A new trip shows the empty greeting and prompt bar.
- The execution trace changes agent statuses as SSE events arrive.
- A draft itinerary appears once and pauses for HITL review.
- Approving or changing the itinerary streams the final response.
- Specialist details remain collapsed under one disclosure.
- Copy, save, and PDF actions work only for an available final/draft plan.
- Mobile navigation opens as a drawer and the prompt composer remains above the message area.

## Known Data and Service Limits

- Groq request size and TPM limits depend on the account tier.
- MCP/provider calls can fail independently; the relevant agent returns fallback guidance where implemented.
- Flight APIs may not supply ticket fares.
- Hotel and weather results are live or estimated research, not confirmed bookings.
- PostgreSQL must remain reachable for LangGraph checkpoint creation and HITL resume.

## Roadmap

- [ ] Add automated graph and API tests.
- [ ] Add browser tests for SSE trace updates and HITL revisions.
- [ ] Add streaming token output for final itinerary text.
- [ ] Add dedicated airfare-pricing provider integration.
- [ ] Add stronger saved-trip persistence beyond browser local storage.
- [ ] Add per-thread conversation history controls.

## License

This project is distributed under the MIT License. See [LICENSE](LICENSE) for the full text.
