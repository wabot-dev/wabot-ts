---
name: wabot-framework
description: Use when working with @wabot-dev/framework — building, reviewing, or debugging chat bots, REST APIs, MCP servers, sockets, async jobs, or any project scaffolded with @wabot-dev/create. Covers project boot, the IProjectRunnerConfig flow, file layout, the WABOT_BUNDLED dev/prod split, and where to dive for each subsystem.
---

# Wabot Framework — Umbrella skill

Wabot is a TypeScript framework for chat bots, REST and Socket.IO APIs, and async/cron work, all wired through a `tsyringe`-based DI container. Code is self-discovered from `src/` at boot time and each subsystem is opt-in via decorators.

## Project boot — `src/_run_.ts`

```typescript
import { run, IProjectRunnerConfig } from '@wabot-dev/framework'

export const config: IProjectRunnerConfig = {}

export default config

if (process.env.WABOT_BUNDLED !== '1') {
  run(config)
}
```

- `run(config)` is the entry point. It scans `directories` (default `['src']`), imports every `.ts`/`.js` it finds (so decorators register), then starts every discovered subsystem.
- `WABOT_BUNDLED=1` is set in production by `npm start` after `npm run build` produces `dist/entry.js` (bundled by `@wabot-dev/framework/dist/build/build.js`). In that mode you must not call `run()` at import time — the bundled entry calls it.
- If `DATABASE_URL` is set to `postgres://…` the runner selects the Postgres backend (repositories, locker, idempotency, rate limiter, audit, transactions). Otherwise it selects the in-memory equivalents. Repositories — the framework's own included — resolve through the active adapter, so there is no manual `container.registerType(ChatRepository, …)` to write.

`IProjectRunnerConfig` fields: `directories?`, `exclude?`, `connectionString?`, `chatAdapters?` (override auto-detect by env keys: `OPENAI_API_KEY` → OpenAI, `OPENROUTER_API_KEY` → OpenRouter, `ANTHROPIC_API_KEY` → Anthropic, `GOOGLE_API_KEY` → Google — each also needs its SDK installed, see below), `preloaded?` (used by the bundled output — skip filesystem scan).

## Entry points and what to install

| Import from                          | Contains                                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@wabot-dev/framework`               | Everything that needs no third-party SDK: core, DI, validation, persistence, REST, MCP servers, sockets, async, auth, `@cmd` / `@socket` / `@whatsApp` / `@kapso` channels, voice |
| `@wabot-dev/framework/testing`       | Harnesses, mocks, `LlmJudge` (see `wabot-testing`)                                                                                                                                |
| `@wabot-dev/framework/ui`            | Views, islands, JSX runtime (see `wabot-ui`)                                                                                                                                      |
| `@wabot-dev/framework/<integration>` | One per SDK-backed integration: `telegram`, `slack`, `hubspot`, `wasender`, `smtp`, `openai`, `anthropic`, `google`, `openrouter`, `deepseek`, `xai`                              |

An integration's SDK is an optional dependency: the app installs it only if it uses that integration (`npm install grammy` for Telegram, `npm install @openrouter/sdk` for OpenRouter, …; the full table is in `wabot-chat`). Importing a subpath without its SDK fails at startup with `Cannot find package '<sdk>'`; setting a provider's API key without its SDK stops the runner with an error naming the package.

The app also owns its tooling as devDependencies — the framework does not install it: `typescript` (^7) and `@yucacodes/ts` (^0.2, the dev runtime; 0.1 does not support TypeScript 7), `esbuild` (`npm run build`), `@types/node`, and `socket.io-client` only to use the socket test harness. Keep them in `devDependencies` so `npm ci --omit=dev` leaves them out of production.

Upgrading an app from 2.x: read [references/upgrade-3.md](references/upgrade-3.md) first. An app with calls stops answering them until its mindset says the realtime model.

## Production build

`npm run build` bundles the app and the framework into one `dist/entry.js` (plus `dist/ui/` when there are islands). Only `pg` stays outside the bundle by default (`external` in `wabot.build.json` or `package.json#wabot` adds more). So the production image needs `dist/`, `package.json` and the production `node_modules` (`npm ci --omit=dev`) — never the sources or the dev tooling. The template's `Dockerfile` does this in stages: build with every dependency, install production dependencies apart, copy both into a slim runtime that runs `node dist/entry.js` with `WABOT_BUNDLED=1`.

## Scripts (from `@wabot-dev/template`)

| Script              | What it does                                                                 |
| ------------------- | ---------------------------------------------------------------------------- |
| `npm run dev`       | `node --import=@yucacodes/ts --env-file=./.env ./src/_run_.ts`               |
| `npm run dev:watch` | Same with `--watch --watch-preserve-output`                                  |
| `npm run cmd`       | Runs `runCmdClient()` — connects to the local cmd channel for terminal chats |
| `npm run build`     | Bundles to `dist/entry.js` via the framework's `build.js`                    |
| `npm start`         | Runs the bundle with `WABOT_BUNDLED=1`                                       |
| `npm run tsc`       | `tsc --noEmit`                                                               |

## Typical layout

```text
src/
  _run_.ts                       # boot: run(config)
  _cmd_.ts                       # optional terminal client
  <bot>/
    <Bot>ChatController.ts       # @chatController + channel decorators
    mindset/<Bot>Mindset.ts      # @mindset implementing IMindset
    modules/<Foo>Module.ts       # @tools (formerly @mindsetModule) with tool functions
    models/<x>/<X>.ts            # Entity subclass
    models/<x>/<X>Repository.ts  # @repository + @memExtension/@dbExtension
```

The runner discovers `@chatController`, `@restController`, `@mcpServer`, `@socketController`, `@uiController`, `@commandHandler`, `@cronHandler`, and `@chatAdapter` by scanning `directories`. No central registration list.

## Subsystem skills

Load the skill that matches the task:

| Task                                                                                                   | Skill                        |
| ------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Wire services, lifecycles, env, config                                                                 | `wabot-di-config`            |
| Validate DTOs, transform input, describe tool args                                                     | `wabot-validation`           |
| Define entities, repositories, queries                                                                 | `wabot-persistence`          |
| Define bot behavior, modules, models                                                                   | `wabot-mindset`              |
| Dev-facing agents, typed/yes-no answers, orders, tool sharing & gating, mindset→agent delegation       | `wabot-agents`               |
| Receive chat messages, configure channels (cmd, socket, telegram, whatsapp)                            | `wabot-chat`                 |
| Let the app's users connect their own channels (their bot, their WhatsApp or phone number) at run time | `wabot-connected-channels`   |
| Bots that talk: phone calls, calls from a web page, voices, recordings                                 | `wabot-voice`                |
| A voice agent that its administrator manages: own accounts, what it says, tests before publishing      | `wabot-managed-voice-agents` |
| Let the app's users create their own assistants and agents: instructions and tools                     | `wabot-user-assistants`      |
| Let the app's users bring their own OpenAI or Anthropic key, so they pay for their use                 | `wabot-user-keys`            |
| Expose REST endpoints                                                                                  | `wabot-rest`                 |
| Expose tools, resources, prompts and widgets (MCP Apps) to MCP clients (Claude, ChatGPT, Cursor)       | `wabot-mcp`                  |
| Let a team use the MCP servers from their own agents: invitations, passkeys, roles per server          | `wabot-mcp-teams`            |
| Expose Socket.IO namespaces with custom realtime events                                                | `wabot-socket`               |
| Server-render web pages, forms, and interactive islands                                                | `wabot-ui`                   |
| Know the visits, clicks and the ad campaign of each lead                                               | `wabot-analytics`            |
| Send email (SMTP, a person's own mailbox, tests)                                                       | `wabot-email`                |
| Background commands, cron schedules, DB transactions                                                   | `wabot-async`                |
| Protect endpoints/sockets with JWT or API key                                                          | `wabot-auth`                 |
| Logger, locking, errors, password hashing, sealed secrets, randomness                                  | `wabot-ops`                  |
| Write tests or evals (harnesses, mocks, LlmJudge)                                                      | `wabot-testing`              |

## Hard rules

- Import only from the package's public entry points (table above): `@wabot-dev/framework`, `/testing`, `/ui` and the integration subpaths. Never import from internal paths (`@wabot-dev/framework/dist/...`).
- Code identifiers are in English; user-facing text (mindset prompts, docs) may be in Spanish or the bot's chosen language.
- Decorators run as **side effects** on import. The project runner relies on this. Do not lazy-load files that contain decorators behind conditional branches.
- Never invent decorators or types not present in the framework source. If a need is not covered, write a plain class with `@injectable()`/`@singleton()` and inject it.
- Do not rename or restructure the discovery scripts (`_run_.ts`, `_cmd_.ts`) without also updating `package.json` and the build output.
