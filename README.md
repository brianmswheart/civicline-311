# CivicLine 311 — Twilio ConversationRelay Municipal Voice AI Hotline

Built for the **Twilio Voice AI Hackathon** (`\$30,000` cash pool, Track 1: The Voice AI Agent, due Jan 25, 2027).

**One phone number every small town can deploy overnight:** callers report potholes, streetlight outages, fallen limbs, or check department hours, permit checklists, and park pavilions in **English or Spanish (DTMF `2`)** — while every call, transcript, barge-in, 911 escalation, and confirmed 311 ticket streams live to a **WCAG 2.1 AA Municipal Dispatch Dashboard**.

## Architecture

```mermaid
flowchart LR
    Caller["Caller (Real Phone)"] -->|"PSTN Call"| Twilio["Twilio Voice + ConversationRelay"]
    Twilio <-->|"wss://.../ws (STT/TTS + Barge-in + DTMF)"| Server["Fastify WebSocket Server (/ws)"]
    Server -->|"Runs FIRST"| Guard["Deterministic 911 Guardrail"]
    Guard -->|"Life-safety phrase"| Alert["911 Instructions + Assertive Banner"]
    Guard -->|"Non-emergency"| LLM["BYO LLM Tool Router (Gemini / OpenAI / Anthropic / Groq / Mock)"]
    LLM <-->|"5 Grounded Tools"| Data["Municipal Hours / Permits / Parks / 311 Confirmation Store"]
    Server -->|"Live SSE (/events)"| Dash["WCAG 2.1 AA Municipal Dispatch Dashboard"]
```

## Features
- **Twilio ConversationRelay (`wss://.../ws`)**: low-latency STT/TTS, barge-in `interrupt` handling, DTMF `2` Spanish switching, DTMF `0` main desk & ADA Coordinator readout.
- **Deterministic 911 Life-Safety Guardrail**: runs *before* any LLM call — phrases like `"gas leak"`, `"fire"`, `"downed wire"`, or `"fuga de gas"` immediately instruct the caller to hang up and dial 911 and raise an `aria-live="assertive"` dispatch banner.
- **Two-Step Spoken Read-Back Confirmation**: `create_311_ticket` requires `confirmed: true` — prevents accidental tickets and handles mid-call corrections (*"actually Oak St, not Elm"*).
- **BYO LLM Router**: supports `gemini`, `openai`, `anthropic`, `groq`, `openrouter`, and built-in deterministic `mock` mode (zero API key required for local testing & browser simulation!).
- **Live SSE Dispatch Dashboard**: WCAG 2.1 AA interface with skip link, semantic landmarks, live transcript monitor, 311 ticket queue, and built-in Interactive Voice Call Simulator.

## Quickstart (Local — Zero API Key Needed)
```bash
npm install
npm test      # Runs full E2E suite (TwiML, WebSocket, 311 confirm, 911 guardrail, DTMF, SSE)
npm start     # Opens http://localhost:3000
```

## Deploy Live With Twilio ConversationRelay (3 Steps)
1. **Deploy WebSocket backend** to Fly.io, Railway, or Render (must support persistent `wss://`).
2. **Set environment variables** from `.env.example`:
   - `PUBLIC_URL=https://your-app.fly.dev`
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`
   - `LLM_PROVIDER=gemini` (or `openai` / `anthropic` / `groq` / `openrouter`) and `LLM_API_KEY=...`
   - Optional: `DEMO_CALL_PIN=...` to protect `POST /api/outbound-call`.
3. **Wire your Twilio phone number:**
   - In Twilio Console → **Phone Numbers** → **Voice Configuration** → **A call comes in** → **Webhook (`POST`)** → `https://your-app.fly.dev/twiml`.

## 2-Minute Devpost Demo Video Script
1. Show the dispatch dashboard side-by-side with your phone on speaker.
2. Call the CivicLine 311 number, ask for Building & Zoning hours, then press **`2`** to switch live to Spanish.
3. Report a streetlight outage at `5th and Main`, interrupt mid-sentence to test barge-in, confirm the read-back, and watch ticket **`311-3001`** pop onto the dashboard in real time.
4. Say *"I smell a gas leak"* to show the instant 911 safety redirect banner.

## License
MIT License — see [LICENSE](./LICENSE).
