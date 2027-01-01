# Call Copilot

A real-time AI copilot for your own calls. It listens through your mic,
transcribes speech live, labels who's speaking, and runs a customizable
prompt against the rolling transcript every few seconds.

> Originally cloned from a legal-intake tool; reworked into a generic,
> single-page personal assistant for any kind of conversation.

---

## What it does

- **Live transcription** — Deepgram streaming ASR or local Parakeet MLX over
  your mic audio.
- **Speaker diarization** — local `pyannote.audio` sidecar labels each
  finalized chunk with `Speaker 1`, `Speaker 2`, …. Labels appear live as
  "Speaker ?" and get back-filled every ~10 seconds.
- **Live AI analysis** — your custom prompt runs against the rolling
  transcript every ~3 seconds (or on demand). Saved-prompt list per device.
- **Entire-call summaries** — hierarchical section summaries capture the full
  transcript, then synthesize decisions, action items, open questions, and
  follow-ups.
- **Local-first** — diarization runs on your machine. Transcripts and
  analysis results live in `server/data/`.
- **Mock mode** — the whole UI works without any API keys, with a generic
  sample conversation.

---

## Prerequisites

- Node.js ≥ 22 and npm ≥ 9
- [uv](https://docs.astral.sh/uv/) with `uv sync --check` support for
  `--install` and the sidecar. It can install Python 3.14 if needed.
- Apple Silicon (only if you want the local Parakeet MLX transcription
  fallback)
- Optional API keys:
  - [Deepgram](https://console.deepgram.com/) — live transcription
  - [OpenAI](https://platform.openai.com/) — analysis prompt
  - [Hugging Face](https://hf.co/settings/tokens) — to download the
    pyannote model

Without keys you get mock transcripts + mock analysis (UI fully usable).
Without the HF token / Python venv, diarization is disabled and the
transcript just shows "Speaker ?".

---

## Install

```bash
./start.sh --install
```

This does the following:

1. If `server/.env` doesn’t exist yet, it creates it from
   `server/.env.example` (mode 600) and asks whether you want to enter API
   keys. Each key is optional, input is hidden, and Enter skips a key. An
   existing `server/.env` is never changed. It also copies
   `client/.env.example` to `client/.env` if that file is missing.
2. Recreates both `node_modules` directories from their lockfiles with
   `npm ci --ignore-scripts`, then runs `npm rebuild esbuild --offline`.
   SQLite uses the native binary bundled with `better-sqlite3`.
3. Runs `uv sync --locked` in `server/diarization/` to create its `.venv`
   (Python 3.14, `pyannote.audio`) from `uv.lock`.

On upgrade, rerun `./start.sh --install`. Normal startup checks the Python
pin and the installed packages against `uv.lock` offline. If the environment
is missing or stale, the app starts without the sidecar.

### Hugging Face setup (one-time, for diarization)

1. Sign in at <https://huggingface.co/>.
2. Generate a read-only token: <https://hf.co/settings/tokens>.
3. Accept the terms for [diarization 3.1](https://hf.co/pyannote/speaker-diarization-3.1),
   [segmentation 3.0](https://hf.co/pyannote/segmentation-3.0) and
   [Community-1](https://hf.co/pyannote/speaker-diarization-community-1).
   See the [sidecar setup](server/diarization/README.md) for the files used by pyannote 4.

---

## Configure

`./start.sh --install` creates `server/.env` and `client/.env` for you. To
create them by hand instead:

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

Those copies are gitignored. The committed examples use empty keys. Do not
commit `.git_bad/`, session files, or audio under `server/data/`.

`server/.env` is loaded by the Node server (dotenv), by the Python sidecar
(python-dotenv, so `uv run service.py` works on its own), and by `start.sh`.
Variables already set in the environment win over `.env`.

`server/.env`:

```env
PORT=8878
DEEPGRAM_API_KEY=...
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-5.6-terra
ANTHROPIC_API_KEY=...
XAI_API_KEY=...

# Pyannote sidecar
DIARIZATION_PORT=8879
DIARIZATION_URL=http://127.0.0.1:8879
HF_TOKEN=hf_xxxxxxxxxxxxxxxxxxxx
DIARIZATION_INTERVAL_MS=10000

# Optional local ASR model, used when DEEPGRAM_API_KEY is absent
PARAKEET_MODEL=mlx-community/parakeet-tdt-0.6b-v2
```

For a custom local sidecar port, set both `DIARIZATION_PORT=9000` (Python
listener) and `DIARIZATION_URL=http://127.0.0.1:9000` (backend destination).
Overriding one does not change the other. A blank URL disables backend
access to the sidecar, including local transcription.

### API keys

Enter keys in the page. On first load, if a key is missing, a dialog asks for
Deepgram, OpenAI, Anthropic, xAI, and Hugging Face keys. Click **Keys** in the
header to change them. Keys are saved in this browser's `localStorage` and
sent to the local server, which holds them in memory. Blank fields keep their
current setting.

`server/.env` still works as a fallback. A key set there is used when the
browser has no value for it. Nothing is written back to `.env`.

Speaker diarization needs both `DIARIZATION_URL` and a Hugging Face token. The
pyannote model loads only after a token is present, so the app runs without
it. The sidecar must be restarted once after pulling this change so it serves
the `/token` endpoint.

`client/.env`:

Leave `VITE_WS_URL` unset while using Vite. The page connects to
same-origin `/copilot-ws`, and Vite proxies that to `PORT` from
`server/.env`. A bare `ws://localhost:8878` does not connect.

---

## Run

```bash
./start.sh
```

This boots three processes in one terminal:

1. **Python pyannote sidecar** on port 8879 when its environment passes validation.
2. **Node backend** on port 8878.
3. **Vite dev server** on port 8877.

`start.sh` binds all three on `0.0.0.0` (every network interface). Open
<http://localhost:8877>, click **Start**, and grant the mic. Do not
port-forward these ports to the internet; the server has no auth.

The browser opens automatically once the backend and Vite respond. Set
`OPEN_BROWSER=0` (e.g. `OPEN_BROWSER=0 ./start.sh`, or in `server/.env`)
to turn this off.

The first call after a cold start takes a few extra seconds because
pyannote downloads + loads the model. Subsequent calls reuse the loaded
pipeline.

---

## Usage notes

- The **prompt** in the top bar is what the AI does on every analysis tick.
  Edit it freely; saved prompts persist in `localStorage`.
- **Pause analysis** keeps transcription + diarization running but stops
  spending OpenAI tokens.
- **Run Now** forces an immediate analysis pass.
- **Summarize Entire Call** processes the complete transcript instead of the
  rolling 3,000-character live-analysis window. Choose GPT-5.6 Terra, Sol, or
  Luna from the model menu to trade off quality, speed, and cost.
- During silence (≥ 3 s) the server queues one analysis pass so the copilot
  "catches up" at natural breaks. It still respects the cadence setting.
- **Models**: the model menu is built from a built-in list plus a live list
  from each provider whose key is set (`GET /models` on the backend, which
  calls OpenAI, Anthropic and xAI `/v1/models` with pagination, a 10-minute
  cache, and a 24-hour limit on stale lists). ↻ refreshes it. If listing fails
  you keep the built-in list, and "Other model ID…" accepts any exact API ID
  (`claude-` goes to Anthropic, `grok-` to xAI, everything else to OpenAI).
  Your saved selection is never dropped. Keys stay on the server.
- **Cadence**: the interval menu (3 s, 10 s, 30 s, 60 s) next to the model
  picker is the minimum gap between automatic analyses, silence included.
  Run Now ignores it. The choice is remembered in `localStorage`.
- **Cost**: the line under the prompt shows the session spend from logged token
  usage and an hourly projection (measured after 3 calls, estimated before).
  Prices are built in (`client/src/lib/analysisCost.ts`, as of 2026-12-26) and
  show "price unavailable" for unknown models. Paused sessions show $0/hour.
- **Status badges**: click Diar or AI for details. Diar shows Starting,
  Active, Retrying (with a countdown), or Error with the last error and what to
  do. AI separates Paused, Waiting (with the reason), Running, and Error.
- **Mic**: the Mic badge has a level meter while listening and a 5-second input
  test while idle. "No signal" appears after 10 s of silence on the input.
- **Corrections**: hover a transcript line to edit its text or change its
  speaker. Manual speakers are locked ("Set by you") and diarization will not
  overwrite them; choose Auto to unlock. Uncertain and unassigned lines are
  flagged, and "N to review" jumps to them. Edits are saved with the session.
- When you press Stop, the server runs a final analysis pass on the remaining
  text. Exports are now version 5 (older versions still import).
- Restart the speaker sidecar after updating; it now returns voice-match
  similarity used for the confidence tiers.
- Tests: `cd server && npm test`, `cd client && npm test`.
- **↓ Export** writes the current session (transcript + analysis + LLM
  log) to a JSON file you can re-load with **↑ Import**.
- **↓ WAV** downloads the raw audio you streamed during this session,
  handy for offline pyannote experiments.

---

## Architecture

```
Browser (React + Vite)            Node backend (Express + ws)            Python sidecar (FastAPI)
  │                                  │                                       │
  │  PCM16 @ 16 kHz over WS (binary) │                                       │
  ├─────────────────────────────────►│                                       │
  │                                  │  → Deepgram Listen v1 (cloud ASR)     │
  │                                  │  → Parakeet MLX (local ASR fallback)  │
  │                                  │  → pyannote.audio every ~10s ────────►│
  │                                  │                                       │  loads
  │                                  │  ← speaker segments  ←────────────────│  pyannote/
  │  transcript + speaker labels     │  → OpenAI on rolling transcript       │  speaker-
  │◄─────────────────────────────────│                                       │  diarization-3.1
```

| Tier | Port | Tech |
| --- | --- | --- |
| Frontend | 8877 | React + Vite + Tailwind |
| Backend  | 8878 | Node 22+, Express, `ws`, OpenAI SDK, direct Deepgram WebSocket |
| Diarization | 8879 | Python 3.14 (uv), FastAPI, `pyannote.audio`, PyTorch |

Periodic diarization covers the last `DIARIZATION_WINDOW_SECONDS` of audio
(default 120 s) every `DIARIZATION_INTERVAL_MS` (default 10 s). Speaker
identity is carried across windows with embeddings. The end-of-session pass
still uses the full recording.

---

## File layout

```
CallHelper/
├── LICENSE                     # MIT
├── README.md
├── start.sh                    # boots all 3 processes
├── package.json                # convenience root scripts
│
├── client/                     # React + Vite frontend
│   └── src/
│       ├── App.tsx
│       ├── main.tsx
│       ├── pages/CopilotPage.tsx
│       ├── components/
│       │   ├── TranscriptPanel.tsx
│       │   └── StatusBadge.tsx
│       └── lib/
│           ├── types.ts
│           └── ws.ts
│
└── server/                     # Node + Python backend
    ├── src/
    │   ├── index.ts            # Express + WS entry point
    │   ├── config/index.ts
    │   ├── lib/
    │   │   ├── audioBuffer.ts      # accumulates PCM, wraps as WAV
    │   │   ├── transcriptBuffer.ts # transcript chunks + speaker labels
    │   │   └── llmLog.ts           # SQLite log of every OpenAI call
    │   ├── services/
    │   │   ├── deepgram.ts         # ASR (+ mock)
    │   │   └── diarization.ts      # client for the pyannote sidecar
    │   ├── routes/
    │   │   ├── sessions.ts
    │   │   └── llmLogs.ts
    │   └── ws/clientSocket.ts      # per-client orchestrator
    │
    ├── diarization/            # Python pyannote sidecar (FastAPI)
    │   ├── service.py
    │   ├── pyproject.toml      # deps; uv.lock pins them, .python-version = 3.14
    │   └── README.md
    │
    └── data/                   # gitignored — sessions + LLM call log
```

---

## API endpoints (Node backend)

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | service status + mock flags + diarization URL |
| `GET` | `/sessions` | list saved sessions |
| `GET` | `/sessions/:id` | fetch one session |
| `GET` | `/llm-logs?sessionId=…` | LLM call log (SQLite-backed) |
| `PATCH` | `/sessions/:id/chunks/:chunkId` | correct a saved line's text or speaker |
| `WS`  | `/copilot-ws` | audio stream + control messages |

---

## Limitations

- **Mic only.** This captures only your microphone — to label the other
  side of a Zoom/Meet/phone call you'd need to route system audio into the
  mic (BlackHole on macOS, VB-CABLE on Windows). Adding a system-audio
  capture path is a sensible next step.
- **No streaming pyannote.** Periodic passes re-diarize the last
  `DIARIZATION_WINDOW_SECONDS` (default 120 s). The final pass still
  processes the whole recording, so very long calls cost more at hang-up.
  For true streaming, swap in [`diart`](https://github.com/juanmc2005/diart).
- **No auth / encryption.** Local dev tool only. Don't expose the server
  port to the internet without putting auth + TLS in front of it. Keys
  entered in the page are stored in plain text in browser `localStorage`, and
  `POST /keys` accepts keys without auth.
- **Recording consent.** Many jurisdictions require all-party consent to
  record. Add a consent banner before deploying this anywhere shared.

---

## Monitoring long calls

Open **Resources** in either call header. Leave it open to track the change in
resident memory. CPU needs two samples, about three seconds apart. Closing
the dialog stops polling. Start with `npm start` to include the local dev
servers and speech worker. The worker row is part of the app total.
Standalone or restricted servers report backend usage only.

Compare app usage with the whole host. High load or memory pressure can
come from other apps. macOS reports its memory pressure level directly.
Linux flags available RAM below 10%. The last successful server autosave
shows the time spent preparing and writing the snapshot and the size of
the buffered PCM audio across the most recent save on this server.
The default interval is 20 seconds. Watch for longer writes as calls grow.

Like the health check, `GET /health/resources` is accessible to clients
that can reach the backend. It returns aggregate readings without process
names, IDs or call content.

## Troubleshooting

- **Diarization disabled / Diar badge says "Offline":**
  - Is `DIARIZATION_URL` set in `server/.env`?
  - Is `server/diarization/.venv` present? Run `./start.sh --install`.
  - Did you accept the model terms and add a Hugging Face key in **Keys** (or set `HF_TOKEN` in `server/.env`)?
  - Try `curl http://127.0.0.1:8879/health` to confirm the sidecar is up.
- **Pyannote slow on the first run:** the model is being downloaded and
  loaded. Watch the diarization terminal for "Pipeline ready".
- **`ASR` badge stuck on "Connecting":** check `DEEPGRAM_API_KEY` and your
  internet connection. Without `DEEPGRAM_API_KEY`, verify that the sidecar is
  running on Apple Silicon and that its Parakeet model can be downloaded.
- **`AI` badge stays "Offline":** add an OpenAI key in **Keys**, or set `OPENAI_API_KEY` in `server/.env`.
  Without a key, the analysis falls back to mock responses.

---

## Roadmap

1. System-audio capture (BlackHole / WASAPI loopback) so both sides of a
   call get diarized.
2. Streaming diarization via [`diart`](https://github.com/juanmc2005/diart).
3. Per-speaker enrollment ("This is me") so labels are "Me / Jane / …"
   instead of "Speaker 1 / Speaker 2".
4. Session history UI with playback.
5. Persistent project / context — let the copilot remember names and
   topics across calls.

---

## License

[MIT](LICENSE). Copyright (c) 2026 makeSmartio.

## Personal Coach Mode

Start the normal stack, open http://localhost:8877/coach and get consent from everyone in range. Use the default mic. Say a short sentence, wait for speaker labels, then pick your voice using the transcript. Recheck the label if it changes. This works best with people sharing a room. Headset audio from a remote caller may be missing.

- Requires the local Parakeet / pyannote sidecar, a loopback DIARIZATION_URL and a configured Hugging Face token with access to the speaker model. The first run may download models. Deepgram is bypassed. The normal Keys dialog is available before starting, on the main page.
- Every diarization pass (default 10 seconds), the app estimates your speaking time, pace, overlapping speech, reply gap, pitch and level shift within the last minute. Select a tile for its definition. Missing measurements display a dash. Mixed speech, missed words, changes in mic distance or a wrong speaker label can distort results. Overlap is not proof of interruption.
- Local suggestions use simple rules. Optional AI suggestions send labeled excerpts from all speakers and measurements to the configured OpenAI service when new speech from you appears. Names in spoken words remain in the excerpts. The key and model come from the server configuration. Provider costs and data policies apply.
- Mute disables microphone input and AI suggestions. Resume keeps the prior window. Stop & clear closes the connection and removes the report. Coach Mode avoids normal session files, browser transcript autosaves and AI log entries. It does not guarantee secure memory erasure. Use a trusted Mac with loopback-only listeners.
- Verify with `cd server && npm run build && node --test test/coach.test.cjs` and `cd client && npm run build` from the project root.
