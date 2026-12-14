<div align="center">

# TripMate AI — Multi-Agent Travel Planner

Plan a practical trip with live flight, hotel, and weather data plus an AI-generated itinerary in one request.

![Python](https://img.shields.io/badge/Python-3.x-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.136.3-009688?logo=fastapi&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-1.2.2-1C3C3C)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Checkpointing-4169E1?logo=postgresql&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-LLM-F55036)
![MCP](https://img.shields.io/badge/MCP-Integrated-6B7280)
![Tavily](https://img.shields.io/badge/Tavily-Search-111827)
![License](https://img.shields.io/badge/License-MIT-green.svg)

[Overview](#overview) • [Architecture](#architecture) • [Features](#features) • [Tech Stack](#tech-stack) • [Setup & Installation](#setup--installation) • [API Reference](#api-reference)

</div>

---

## Overview

TripMate AI is a travel-planning web app and API. Submit a natural-language request and a LangGraph workflow retrieves flight, hotel, and weather information through MCP servers, drafts an itinerary, then composes a final trip plan. FastAPI serves both the browser interface and JSON endpoint; PostgreSQL stores LangGraph checkpoints associated with a thread ID.

The workflow is deliberately split into focused agents: MCP-backed data retrieval stays separate from itinerary generation, and the final response brings the retrieved information together. The graph runs these agents in a fixed sequence.

## Features

- ✈️ **Flight agent:** Uses the AviationStack MCP server to retrieve airport and flight/tool information. It does not provide ticket-price guarantees.
- 🏨 **Hotel agent:** Uses the Tavily MCP server for hotel and accommodation research. Hotel state is capped at 2,500 characters.
- 🌦️ **Weather agent:** Uses a custom FastMCP weather server backed by OpenWeather for current conditions and a five-entry forecast. Weather state is capped at 1,500 characters.
- 🗺️ **Itinerary agent:** Uses Groq's `openai/gpt-oss-120b` model to draft a practical, budget-aware itinerary from bounded flight, hotel, weather, and user-query inputs.
- 🧳 **Final response agent:** Formats the trip into a summary, flight information, hotel suggestions, weather guidance, day-by-day itinerary, estimated budget, and recommendations.
- 🗄️ **PostgreSQL checkpointing:** LangGraph's `PostgresSaver` checkpoints graph state using a thread ID.
- 🌐 **FastAPI web UI and API:** Includes a browser-based planner, copy and PDF-download actions, plus a JSON API.

> [!NOTE]
> Flight lookup returns live/status data when available, not airfare quotes. Results depend on the configured AviationStack account and upstream API availability.

## Architecture

```mermaid
flowchart LR
	User[User] --> UI[FastAPI web UI<br/>GET /]
	User --> API[FastAPI JSON API<br/>POST /api/travel]
	UI --> API
	API --> Runner[run_travel_agent<br/>TravelState + thread_id]
	Runner --> Graph[LangGraph StateGraph<br/>compiled with PostgresSaver]

	subgraph MCP[MCP integration]
		Tavily[Tavily MCP<br/>streamable HTTP]
		Aviation[AviationStack MCP<br/>stdio via uvx]
		Weather[Custom Weather MCP<br/>stdio via Python]
	end

	subgraph Workflow[Sequential TravelState workflow]
		Start((START)) --> Flight[flight_agent]
		Flight --> Hotel[hotel_agent]
		Hotel --> WeatherAgent[weather_agent]
		WeatherAgent --> Itinerary[itinerary_agent<br/>Groq LLM]
		Itinerary --> Final[final_agent<br/>Groq LLM]
		Final --> End((END))
	end

	Flight -. MCP tools .-> Aviation
	Hotel -. MCP tools .-> Tavily
	WeatherAgent -. MCP tools .-> Weather
	Graph --> Start
	End --> Result[Travel plan + retrieved results]
	Result --> API

	DB[(PostgreSQL<br/>PostgresSaver)] -. checkpoints graph state .-> Flight
	DB -. checkpoints graph state .-> Hotel
	DB -. checkpoints graph state .-> WeatherAgent
	DB -. checkpoints graph state .-> Itinerary
	DB -. checkpoints graph state .-> Final
```

`TravelState` carries `messages`, `user_query`, `flight_results`, `hotel_results`, `weather_results`, `itinerary`, and `llm_calls`. The compiled graph uses a PostgreSQL checkpointer, which persists state as graph execution advances. The API creates a `user_<uuid>` thread ID when the caller does not supply one.

| Node | Role | TravelState inputs → outputs | MCP or model |
| --- | --- | --- | --- |
| `flight_agent` | Resolve airports and retrieve flight/tool information | `user_query` → `flight_results`, `messages`, `llm_calls` | AviationStack MCP |
| `hotel_agent` | Search for hotel information and cap the saved result | `user_query` → `hotel_results`, `messages`, `llm_calls` | Tavily MCP |
| `weather_agent` | Extract the destination and fetch current weather plus forecast | `user_query` → `weather_results`, `messages` | Custom Weather MCP |
| `itinerary_agent` | Draft a practical, budget-aware itinerary from bounded inputs | `user_query`, `flight_results`, `hotel_results`, `weather_results` → `itinerary`, `messages`, `llm_calls` | Groq (`openai/gpt-oss-120b`) |
| `final_agent` | Format the complete response from bounded state sections | `user_query`, `flight_results`, `hotel_results`, `weather_results`, `itinerary` → `messages`, `llm_calls` | Groq (`openai/gpt-oss-120b`) |

## Tech Stack

| Layer | Technologies |
| --- | --- |
| Orchestration | LangGraph `1.2.2`, LangChain `1.3.2` |
| MCP | `langchain-mcp-adapters`, MCP Python SDK `1.28.1`, Tavily streamable HTTP MCP, AviationStack stdio MCP via `uvx`, custom FastMCP weather stdio server |
| LLM | Groq via `langchain-groq`; `openai/gpt-oss-120b` |
| External services | Tavily hotel research, AviationStack flight tools, OpenWeather current/forecast tools |
| Backend & validation | FastAPI `0.136.3`, Pydantic (FastAPI request model), Uvicorn `0.48.0`, Jinja2 `3.1.6` |
| Database | PostgreSQL, Psycopg `3.3.4`, `psycopg_pool` `3.3.1`, `langgraph-checkpoint-postgres` `3.1.0` |
| Frontend | HTML, CSS, vanilla JavaScript, Marked, html2pdf.js |
| Supporting data & configuration | `airportsdata`, `pycountry`, `python-dotenv`, `certifi` |

## Project Structure

```text
.
├── app.py
├── backend.py
├── mcp_client.py
├── mcp_client_test.py
├── custom_weather_mcp_server.py
├── LICENSE
├── README.md
├── requirements.txt
├── test.py
├── static/
│   ├── script.js
│   └── style.css
├── templates/
│   └── index.html
└── tools/
	 ├── __init__.py
	 ├── flight_tool.py
	 └── tavily_tool.py
```

The tree lists project source and documentation; local configuration, Git metadata, and generated Python cache files are omitted. The repository currently has no `.env.example` file; the environment template below is for creating your local `.env` file.

## Setup & Installation

### Prerequisites

- Python with support for the syntax used in this project (Python 3.10 or newer is recommended).
- A PostgreSQL database reachable from the machine running the app.
- API credentials for Groq, Tavily, AviationStack, and OpenWeather.
- `uvx` available on `PATH` so the AviationStack stdio MCP package can start. Install it with `pip install uv` if it is not already available.

### Install

1. Clone the repository and enter its directory:

	```bash
	git clone <repository-url>
	cd TripBuddy-AI-A-Multi-Agent-Travel-Planner-with-LangGraph
	```

2. Create and activate a virtual environment.

	**Windows PowerShell:**
	```powershell
	python -m venv .venv
	.\.venv\Scripts\Activate.ps1
	```

	**macOS/Linux:**
	```bash
	python -m venv .venv
	source .venv/bin/activate
	```

	Or use Conda:
	```bash
	conda create -n tripmate python=3.11
	conda activate tripmate
	```

3. Install the pinned dependencies:

	```bash
	pip install -r requirements.txt
	```

4. Use this `.env.example`-style template to create a `.env` file in the project root. It lists the variables read by the application:

	```dotenv
	GROQ_API_KEY=your_groq_api_key
	TAVILY_API_KEY=your_tavily_api_key
	AVIATIONSTACK_API_KEY=your_aviationstack_api_key
	OPENWEATHER_API_KEY=your_openweather_api_key
	DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE
	DEFAULT_ORIGIN_IATA=DAC
	```

	`GROQ_API_KEY`, `TAVILY_API_KEY`, `AVIATIONSTACK_API_KEY`, `OPENWEATHER_API_KEY`, and `DATABASE_URL` are the service configuration values. `DEFAULT_ORIGIN_IATA` is optional and defaults to `DAC`; it is used when a flight request identifies a destination but no origin. The application adds `sslmode=require` to `DATABASE_URL` when it is not already specified. Keep real credentials private and do not publish them in a repository.

	> [!TIP]
	> The PostgreSQL connection and checkpoint tables are initialized when `backend.py` loads. Ensure the database is reachable before starting the server or CLI.

5. Start the FastAPI web app using either command:

	```bash
	python app.py
	```

	Or:

	```bash
	uvicorn app:app --host 127.0.0.1 --port 8000 --reload
	```

	Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in a browser.

6. To run the interactive CLI smoke test in another terminal:

	```bash
	python test.py
	```

	Enter a travel request when prompted. This script invokes the same travel-agent workflow and prints the final answer.

> [!WARNING]
> The existing `.gitignore` does not currently exclude `.env`. Before pushing to GitHub, make sure your populated `.env` and all real credentials are excluded from version control.

## API Reference

### `GET /`

Returns the TripMate AI HTML web interface.

### `POST /api/travel`

Accepts a natural-language travel request. `thread_id` is optional; when omitted, the server creates one. The browser client reuses its saved thread ID for subsequent submissions.

**Request:**

```json
{
  "message": "Plan a 5-day trip to Tokyo from Dhaka with flights, hotels, and sightseeing under $2,000.",
  "thread_id": "user_example-thread"
}
```

`message` is required and must contain non-whitespace text. `thread_id` may be omitted or set to `null`.

**Success response (`200`):**

<details>
<summary>Show sample response</summary>

```json
{
  "success": true,
  "thread_id": "user_example-thread",
  "answer": "## Trip Summary\nA sample five-day Tokyo plan...",
	"flight_results": "Live flights from DAC to NRT\n\nAirline: Example Air\nFlight: EA123",
	"hotel_results": "1. **Example hotel**\n   https://example.com/hotel\n   Sample search result snippet.",
  "weather_results": "Current Weather:\n...\nForecast:\n...",
  "itinerary": "Day 1: Arrive in Tokyo and check in...",
  "llm_calls": 4
}
```

</details>

The response fields `flight_results`, `hotel_results`, `weather_results`, `itinerary`, and `answer` are text strings. `llm_calls` is the current LLM invocation counter: it is incremented by the flight, hotel, itinerary, and final agents, while MCP-only weather retrieval does not increment it. MCP data is bounded before it enters state and prompt contexts, keeping PostgreSQL checkpoints and LLM inputs compact. This example is illustrative; live tool results and generated content vary.

An empty or whitespace-only `message` returns HTTP `400` with `{"success": false, "error": "Message cannot be empty."}`. A body that fails Pydantic request validation returns HTTP `422`. An unhandled processing error returns HTTP `500` with `success: false` and an `error` message.

**Example with cURL:**

```bash
curl -X POST http://127.0.0.1:8000/api/travel \
  -H "Content-Type: application/json" \
  -d '{"message":"Plan a 5-day trip to Tokyo from Dhaka with hotels and sightseeing."}'
```

### `GET /health`

Returns a simple application health response:

```json
{
  "status": "ok",
  "message": "AI Travel Planner API is running"
}
```

## Future Roadmap

- [ ] Add conditional graph routing so the workflow can skip searches that are not relevant to a request.
- [ ] Add explicit multi-turn conversation controls and clearer thread lifecycle management.
- [ ] Stream planning progress and generated responses to the web UI.
- [ ] Add automated tests for API validation, graph state transitions, and tool error handling.
- [ ] Add airfare pricing through a dedicated flight-pricing provider; AviationStack currently supplies flight/status data, not ticket fares.

## License

This project is distributed under the MIT License. See [LICENSE](LICENSE) for the full text.