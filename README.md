# 🐋 Whalecap

**Local DeepSeek proxy that paces your spending to a monthly budget.**

Load credits once on [platform.deepseek.com](https://platform.deepseek.com). Whalecap spreads them safely across the month — no surprise bills, no hard cutoffs at the wrong moment. Works with opencode, Cline, Cursor, Aider, and any OpenAI-compatible tool.

---

## How it works

```
opencode / Cline / Cursor / Aider
           ↓
  localhost:4000/v1   ← point your tools here
           ↓
  Whalecap (budget check → ledger write)
           ↓
  api.deepseek.com
```

Whalecap sits between your coding tools and DeepSeek. Your real API key never touches your tools — they talk to a local proxy that enforces a time-windowed budget and logs every request.

---

## Install

```bash
npm install -g whalecap
```

Requires Node 18+.

---

## Quick start

```bash
whalecap setup   # one-time: API key, budget, installs opencode
whalecap         # start the proxy + opencode web UI
```

Setup will:
1. Ask for your DeepSeek API key and monthly budget
2. Install [opencode](https://opencode.ai) (the coding agent) if not already present
3. Write opencode's config to point at the Whalecap proxy
4. Optionally set up Tailscale for remote access from your phone
5. Start everything and open your browser

---

## What runs

| Service | URL | Purpose |
|---|---|---|
| opencode web | `http://localhost:7878` | AI coding agent (browser UI) |
| Whalecap proxy | `http://localhost:4000/v1` | DeepSeek API proxy + budget enforcer |
| Dashboard | `http://localhost:3080` | Spend monitor |

Run `whalecap` any time to start all three.

---

## Connecting other tools

Point any OpenAI-compatible tool at the proxy instead of DeepSeek directly:

| Setting | Value |
|---|---|
| Base URL | `http://localhost:4000/v1` |
| API Key | shown during `whalecap setup` |
| Model | `deepseek-v4-pro` |

Works with Cline, Cursor, Aider, Continue, and anything else that speaks the OpenAI chat completions API.

---

## Remote access (phone / away from home)

During setup, Whalecap optionally installs [Tailscale](https://tailscale.com). Once connected, opencode web and the dashboard are reachable from any device on your tailnet:

```
http://<tailscale-ip>:7878   ← opencode web
http://<tailscale-ip>:3080   ← dashboard
```

Your Tailscale IP is shown each time you run `whalecap`.

---

## Budget pacing

Whalecap divides your monthly budget into time windows and tracks spend per window. When a window is exhausted it waits for the next refill rather than blocking you entirely — requests are answered with a friendly in-chat message explaining when budget refills.

The dashboard at `http://localhost:3080` shows remaining budget, window status, and a full request log.

---

## Data

Everything is stored locally in `~/.whalecap/ledger.db` (SQLite). Nothing is sent anywhere except your actual DeepSeek API requests.

---

## License

MIT
