# Dys2D

A lightweight, retro **Deep Field Pixel** 2.5D isometric web client, PulseChain wallet, and dual-slot embodied AI companion for **Dysnomia** on PulseChain (chain id `369`) — connecting natively via binary browser WebSocket directly to the live Dysnomia multiplayer game server (`wss://game.enterdysnomia.com`, zero backend proxy required).

---

## Highlights

- **Zero-Download Multiplayer with 1:1 3D Parity** — PixiJS v8 nearest-neighbor 2:1 isometric world inheriting the exact 724 m deterministic Julia-set heightfields across **942+ QING territories**, Core Plaza, Hypobar skyline towers, sequential outer sites (Affection Fair, Garage, Skyline Landmark, Swap Hall), 91×91 A* roads, 256-bit Chebyshev neighbour border gates, and all 15 creature heads + 8 wallet-derived outfits. 2D web players and 3D Godot players share the same live rooms, avatars, chat, voice, bumps, and table matches.
- **All 4 Walk-In Interiors + Live On-Chain Feeds** — Step directly into **Sunny's Pub** (bar pours, pool, twenty-one, Telegram bridge TV), **QING Hall** (live PulseChain room log + on-chain `QING.Chat`), **Rave Arcade** (19 playable CRT cabinets + BPM synth), and **The Void** (orbiting Fomalhaute log + Seven Scenes + Seal).
- **19 Playable 320×240 Retro CRT Arcade Cabinets & Cross-Client Mini-Games** — Deterministic **8-Ball Pool** and block-hash **Twenty-One** (`NetMatch` + honour-bound `AFFECTION` wagers), all **6 UTC Daily Challenge** games (`Void Lanes`, `Bar Raiser`, `Entropy Drift`, `Motzkin Sieve`, `Qing Orbit`, `YUE Courier`), **Pact Forge**, **Folklore Duel**, and a full 151-opcode NMOS 6502 **Folklore CPU (`FK6502`)** running all **11 `.fkc` game & art cartridges** right in the browser.
- **Positional 3D WebAudio Voice, Ambient Synth & Mobile Touch Controls** — User-gesture-gated Push-to-Talk (`[V]`) spatial voice (`163 B` IMA-ADPCM / `320 B` μ-law), muted-by-default procedural multi-scene synthesizer, stumble bump physics, Online Roster & `"Join me"` invites (`[P]`), and an auto-detected mobile/tablet virtual thumbstick + pinch-zoom HUD.
- **3-Mode PulseChain Wallet & Mandatory `txGate`** — Supports **Mode A** (EIP-6963 browser wallets like MetaMask / Rabby), **Mode B** (AES-GCM-256 + 600k PBKDF2 IndexedDB local vault), and **Mode C** (YOLO), with automatic default `C_AUTH` sign-in on connect/unlock (respecting 24 h tokens and explicit Sign Out). Every on-chain write passes `policy check → DRYRUN simulation → human approval modal → broadcast → resilient receipt confirmation → journal` with zero bypass paths.
- **Dual-Slot BYOK AI Architecture (Personal Ops + Embodied Companion)** — Powered client-side by LangGraph + OpenRouter BYOK (lazy-loaded on demand; zero keys on any server):
  - **⚡ Personal Dysnomia Ops Assistant ("Pocket Terminal")** — 35 location-independent PulseChain/strategy/KB/plan tools (including atomic **`dss_setup` / `dss_snipe`** self-snipe world chat, `CHEON.Su`, `META.Beat`, PulseX V2 swaps, YUE `Hong`/`Hung`, venue creation/deeds, and 66-doc BM25 knowledge search) plus an opt-in **Autopilot** steering toggle (OFF by default; WASD/click immediately takes back the wheel).
  - **🤖 Concurrent Embodied Companion** — Walks beside you on its own pixel avatar and secondary WebSocket (`WS #2`), scouts remote QINGs independently, supports pluggable **Persona Packs (`🎭`)** with a 5-Axis Social Physics Engine & Fenced Entity Dossiers, and upgrades from a zero-write **Guest Sidekick** into a **Full Social Companion** on its own isolated `vault:companion` wallet + tighter `companionGate` policy caps (with strict perception-turn write stripping and `UNTRUSTED CONTENT FENCE` prompt-injection defense).

---

## Controls

| Action | Desktop | Mobile / Tablet |
| --- | --- | --- |
| Move / Sprint | `WASD` or Arrow keys (`Shift` to sprint) / Click ground | Floating left virtual thumbstick (`WALK`/`RUN` toggle) |
| Jump / Hop | `Space` | `HOP` button |
| Interact / Enter Door / Play Desk | `E` (when near a highlighted landmark or door) | `E` button or tap landmark |
| Push-to-Talk Spatial Voice | Hold `V` (enable mic in Audio popover first) | `MIC` button |
| Camera Pan / Zoom | Right-drag or Middle-drag pan · Scroll zoom · `0` reset | 1-finger drag peek · 2-finger pinch zoom |
| Chat / Online Roster / Minimap | `Enter` Chat · `P` Social · `N` Minimap | HUD quick pills |
| Field Warp / 942-QING Explorer | `M` Quick Warp · `F` Full Field Explorer | Top-left territory crest / `Field` pill |
| TxGate Journal & Ω Radar / AI Agent | `G` Chain & Policy Drawer · `K` AI Agent Drawer | Top-right `Chain` / `Agent` pills |

---

## Bring Your Own OpenRouter Key (BYOK)

Dys2D has **no backend server** and sends zero telemetry. To activate the **Personal Ops Assistant** or **Embodied Companion** (`[K]`):

1. Open the **Agent Drawer** (`[K]`) and click the **⚙ Settings** button.
2. Paste your [OpenRouter](https://openrouter.ai/) API key (`sk-or-v1-…`). It is stored strictly in your own browser's `localStorage` and sent directly from your browser to `https://openrouter.ai/api/v1`.
3. Choose any preset model (or click **↻ Fetch Catalog** to browse the full live OpenRouter catalog) independently for Personal Ops (`temp 0.2`) and Companion (`temp 0.75`).

---

## Security & Privacy Model

- **Zero Backend / Pure Static Client:** All game traffic connects directly to `wss://game.enterdysnomia.com`, chain reads/writes connect directly to your chosen PulseChain RPC (`https://rpc.pulsechain.com` default with read-only multi-RPC fallback), and AI calls connect directly to OpenRouter.
- **Non-Bypassable `txGate`:** Every manual desk action and AI tool defaults to read-only `DRYRUN` (`eth_call` + `estimateGas` + Dysnomia custom error decoding) and requires explicit human approval in Mode A/B via `<dialog>` `TxApprovalModal` (visually distinguished between cyan **⚡ PLAYER WALLET** and violet-gold **✦ COMPANION VAULT**).
- **Dual-Wallet Isolation:** Player (`vault:player`) and Companion (`vault:companion`) maintain strictly separate IndexedDB encrypted vaults, separate `PolicyConfig` / `SessionDayCounters`, separate 24 h `C_AUTH` session tokens, and separate DSS bundler records.
- **Anti-Injection & Chat Hygiene:** All remote peer names, Say chat, and on-chain room logs are wrapped in `UNTRUSTED CONTENT FENCE`. Autonomous Companion perception turns structurally strip ALL wallet write tool schemas. AI agents never auto-post to Telegram.
- **Local Dev Secrets:** Production builds (`dist/`) compile `virtual:dys-dev-env` to `{}`. Never put keys in `VITE_*` variables.

---

## Quick Start (Local Development)

Requires Node.js 20+.

```bash
cd app
npm install
npm run dev
```

Open `http://localhost:5173` in a WebGL-capable browser.

### Optional Dev `.env`

For local development only, you may create an untracked `app/.env` file (served solely in `vite dev` / Vitest and stripped to `{}` in `dist/`):

```bash
# Optional — never prefix with VITE_
OPENROUTER_API_KEY=sk-or-v1-...
```

---

## Deploy Static Build on Vercel

`app/vercel.json` is pre-configured for zero-backend static hosting with SPA rewrites and immutable asset caching:

1. Import this repository in Vercel.
2. Set **Root Directory** to `app`.
3. Keep the defaults:
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Deploy — no environment variables or serverless functions are required.

---

## Verification & Testing

```bash
cd app
npm run typecheck          # strict tsc --noEmit
npm run test               # fast offline Vitest suite
npm run build              # tsc --noEmit && vite build (production bundle)
```

Optional opt-in integration suites (excluded from fast offline `npm run test`):

```bash
cd app
npm run test:fork          # PulseChain mainnet Anvil fork suite (requires Foundry `anvil`)
npm run test:agent-live    # Live OpenRouter multi-model scouting & fence eval (requires OPENROUTER_API_KEY in app/.env)
```
