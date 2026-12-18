# NIGHT SHIFT: THE LAST CUSTOMER

A browser-based first-person horror game prototype with a real Node.js + Socket.IO multiplayer backend and PostgreSQL save storage.

> **Honest build status:** this repository is a playable early-access foundation, not a finished premium game. The current build includes the 3D store loop, first-person controls, interaction tasks, flashlight/battery, local horror events, a shared online lobby, server-driven player movement, shared task state, synchronized enemy position/attacks, text chat, reconnect-in-session support, and database-backed progression checkpoints. The five-night campaign narrative, four bespoke maps, proximity voice, spectator mode, full customer purchasing simulation, polished animation/model assets, and production-grade user accounts still need further development. The UI does not pretend those unfinished systems are complete.

## Current playable features

- Three.js 3D first-person environment with real-time lighting, shadows, fog, rain particles, and a cinematic HUD.
- Mouse-look / pointer lock, WASD or arrow-key movement, collision blocks, interaction raycasts, and pause controls.
- Register interaction and item scanning, two restock targets, spill cleaning, telephone, security monitor, and front-door lock task.
- Flashlight toggle and draining battery, health, a timed midnight-to-6AM shift, random ambience/flicker events, wandering customers, and a night-scaled hostile entity.
- Singleplayer runs without another player. The browser-only client can also be run separately from the backend.
- Online lobbies for up to four players: create/join with invite code, public quick-match, ready state, host start, synchronized player movement, shared task completion, shared enemy simulation, text chat, teammate revive, and in-session reconnect support.
- PostgreSQL profile/progression records and local browser settings / fallback save.

## Controls

| Input | Action |
|---|---|
| W / Arrow Up | Move forward in the direction the camera is facing |
| A / Arrow Left | Move left |
| S / Arrow Down | Move backward |
| D / Arrow Right | Move right |
| Mouse | Look (mouse right turns the view right; mouse up looks up) |
| E | Interact with the object under the crosshair |
| F | Toggle flashlight |
| R | Revive a nearby downed teammate |
| Esc | Pause |
| Enter | Open / close the multiplayer chat while looking |

Click the game view to capture the mouse. Click again after leaving pointer lock.

## Run locally

Requirements: Node.js 20+ (Node 22 recommended), npm, and Docker Desktop (for PostgreSQL).

1. Open a terminal in this folder.
2. Install packages:

   ```bash
   npm install
   ```

3. Start PostgreSQL:

   ```bash
   docker compose up -d db
   ```

4. Copy `.env.example` to `.env`. The default `DATABASE_URL` is ready for the included local PostgreSQL container.
5. Start the client and multiplayer server:

   ```bash
   npm run dev
   ```

6. Open `http://localhost:5173`. The Vite client proxies `/api` and `/socket.io` to the Node server at `http://localhost:3000`.

To play the browser-only singleplayer client without starting PostgreSQL or the multiplayer server, run `npm run dev:client` and open the Vite URL. Online functions and cloud saves will be unavailable in that mode; local settings still work.

For a production-like local test:

```bash
docker compose up --build
```

Then open `http://localhost:3000`.

## Deploy online with Render

The included `render.yaml` defines one Node web service plus a managed PostgreSQL database. The app and Socket.IO endpoint share the same public origin, avoiding a separate frontend/backend URL configuration. `render-free.yaml` is an optional temporary test configuration; its free database expires after 30 days and the free web service may spin down, so do not rely on it for long-term campaign saves.

1. Create a GitHub repository and push this project folder to it.
2. In Render, create a **Blueprint** and connect that repository.
3. Review the resources and billing shown by Render before approving deployment. The current Blueprint selects a paid web-service plan and a paid managed Postgres plan so the database is persistent; hosting charges are set by Render and can change.
4. Deploy the Blueprint. Render supplies `DATABASE_URL`; the service binds to Render's `PORT` and serves the client plus Socket.IO.
5. After deploy, open the web service URL and check `/api/health`. It should return `ok: true`, `database: "connected"`, and `multiplayer: true`.
6. Share the Render URL with players. A custom domain can be attached in the Render service settings.

Render's web services support WebSocket connections and managed Postgres. Free web services can spin down after inactivity, and Render's free Postgres has a 30-day lifetime, so the paid Blueprint is the persistent option. Review current platform limits and pricing before choosing a plan.

## Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Required PostgreSQL connection string |
| `PORT` | HTTP port; Render provides it automatically |
| `NODE_ENV` | Set to `production` on the host |
| `ALLOWED_ORIGIN` | Optional comma-separated Socket.IO origin allowlist; omit for same-origin deployment |

Never commit `.env` or database credentials.

## Backend behavior

- Socket.IO handles room creation/joining, matchmaking, ready states, shared objectives, chat, movement input, snapshots, enemy movement, damage, and revive validation. Lobbies are currently held in one Node process; run one server instance until a Socket.IO Redis adapter and shared lobby store are added for horizontal scaling.
- Clients send movement intent rather than their coordinates. The server simulates movement and broadcasts authoritative positions at 20 Hz.
- PostgreSQL stores a guest profile keyed by a browser-generated UUID plus campaign completion, unlocks, achievements, cosmetics, and a JSON save checkpoint.
- Browser local storage stores non-sensitive settings and a local fallback save.

## Important production hardening still required

This is not yet ready for a public competitive service. Guest UUIDs are not account authentication, lobby codes are not an identity system, and the current service needs rate limiting, stronger server-side validation, moderation controls, and abuse monitoring before an unrestricted public release. The game also needs an integration / load test pass with several real browsers before claiming production reliability. Proximity voice requires a separate WebRTC signaling/media layer and is intentionally not represented as implemented.

## Project structure

```text
src/                 Three.js client, UI, controls, gameplay
server/index.js      Express, Socket.IO, PostgreSQL, lobby simulation
render.yaml          Render Blueprint for web service + PostgreSQL
Dockerfile           Production container build
docker-compose.yml   Local PostgreSQL + production-like app
```
