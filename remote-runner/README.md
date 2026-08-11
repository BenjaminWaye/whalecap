# remote-runner

Make a local service reachable from your phone over Tailscale — generalized
out of Whalecap's opencode-specific "away from home" setup into a small,
app-agnostic service registry.

remote-runner doesn't know anything about LLMs, coding agents, or budgets —
it just answers "is this port reachable, and what's the URL?" for whatever
you register. Cappy (or opencode, or a Jupyter server, or anything else with
a local port) can register itself, but remote-runner has zero dependency on
any of them.

## Usage

```
remote-runner add dashboard --port 3080 --description "spend dashboard"
remote-runner add proxy --port 4000
remote-runner list
remote-runner up       # wait for each service to come up, print localhost/LAN/Tailscale URLs
remote-runner status   # same, but a quick snapshot instead of waiting
remote-runner remove proxy
```

Services are stored in `~/.remote-runner/services.json`. Other Node tools
can register programmatically via `sdk.ts` instead of shelling out to the
CLI:

```ts
import { registerService } from 'remote-runner/sdk';
registerService({ name: 'my-tool', port: 5173 });
```

## Status

M1–M2 from the project plan: service registry + CLI (add/remove/list) and
the Tailscale/network reachability wiring (lifted from Whalecap's
installer). Not yet implemented: the status/QR web page, reboot persistence.

## Development

```
npm install
npm test
npm run dev -- list
```
