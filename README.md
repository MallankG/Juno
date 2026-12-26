<div align="center">

# Juno

**A personal assistant that lives on your phone and gets to know you.**

Juno reads your calendar and mail, tells you what matters today, drafts replies, adds the events you approve, and remembers what you tell it. You can talk to it out loud, and it nudges you with notifications.

[Live app](https://juno-mallank.vercel.app) · [Launch video](demo/juno-launch.mp4) · [Demo video](demo/juno-demo.mp4) · [7 s teaser](demo/juno-hook.mp4) · [Architecture](#architecture) · [Run it yourself](#run-it-yourself)

</div>

[![Juno launch video](demo/juno-launch.jpg)](demo/juno-launch.mp4)

---

## Why Juno

Most assistants are a chat box that forgets you between sessions. Juno is built around three ideas:

1. **It remembers.** Facts you mention ("Priya visits on Saturday", "I hate early meetings") go into long-term memory. Each night Juno reviews your feedback and corrects what it got wrong.
2. **It proposes, you decide.** Juno never sends mail and never writes to your calendar without asking. Drafts land in your Gmail drafts folder; events need a tap to approve.
3. **It shows up on its own.** A morning brief at 07:00 and a weekly review on Sunday evening arrive as push notifications, without you opening the app.

It is a personal project. It started as an entry for the eve.dev Builder Challenge and I've kept building it since.

## Features

| | |
| --- | --- |
| **Morning brief** | 07:00 every day: today's calendar, unread mail and Slack, a short plan, and one quote. Saved in the app and sent as a notification. |
| **Mail triage** | Sorts unread mail and saves suggested replies as **Gmail drafts**. Juno never sends mail. |
| **Calendar proposals** | Spots events in mail and chat and proposes them. Nothing is created until you approve. |
| **Recurring rules** | Approve a rule once ("every Monday 09:00, standup, 30 min") and Juno adds it each week. Remove it any time. |
| **Weekly review** | Sunday 18:00: what went well, what's coming, three suggestions. |
| **Long-term memory** | Facts about you are stored and recalled per person. A nightly job updates or forgets facts based on your corrections. |
| **Voice** | Tap the mic, speak, hear the answer. |
| **Ember** | Juno's face: a glowing disc whose feelings live in its eyes. It blinks, follows your finger, thinks while working and shows a mood with every reply. Festivals and birthdays get their own hat. |
| **Make it yours** | Rename the assistant, pick a colour, or upload your own photo. |
| **Multi-user** | Every account has its own memory, Google connection, settings and notifications. |
| **Installable** | A PWA: add it to your home screen on iOS or Android. |

## Tech stack

| Layer | Choice | Why |
| --- | --- | --- |
| Agent framework | [eve](https://eve.dev) 1.5 | Durable sessions, tools with approvals, channels, schedules and workflow history out of the box |
| Model | `openai/gpt-oss-20b` on [Groq](https://groq.com) via `@ai-sdk/openai-compatible` | Fast, supports tool calling, has a free tier |
| Memory | [Supermemory](https://supermemory.ai) | Semantic recall of facts, scoped per user |
| Voice | [Deepgram](https://deepgram.com): Nova-3 speech-to-text, Aura-2 text-to-speech | Low latency, generous free credit |
| Integrations | Google Calendar and Gmail (OAuth 2), optional Slack bot | Minimum scopes: read, create events, compose drafts |
| Frontend | [Effect UI](https://github.com/Effect-TS/ui) + Effect 4, built with Vite | Typed state machine for the whole app, no framework runtime |
| Storage | Vercel Blob (private store), local JSON file in development | Accounts, tokens, rules, briefs, learning log |
| Hosting | Vercel (functions + cron) | Deploys from `main`; schedules run the daily jobs |
| Notifications | Web Push (VAPID) + service worker | Free, works on installed iOS and Android apps |
| Auth | Username and password (scrypt), HMAC-signed bearer tokens | No third-party auth provider needed |

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Phone / browser (PWA)"]
    UI["Effect UI app<br/>avatar · chat · voice · settings"]
    SW["Service worker<br/>push + offline shell"]
  end

  subgraph Vercel["Vercel"]
    direction TB
    CH["eve channels<br/>eve · account · voice · jobs · home"]
    AG["eve agent<br/>instructions + tools"]
    SC["Schedules (cron)<br/>brief · rules · memory review · weekly"]
    BL[("Vercel Blob<br/>private store")]
  end

  UI -- "HTTPS + bearer token" --> CH
  CH --> AG
  SC -- "runs each job per user" --> AG
  AG <--> BL
  CH <--> BL

  AG -- "chat completions" --> GROQ["Groq<br/>gpt-oss-20b"]
  AG -- "remember / recall" --> SM["Supermemory"]
  AG -- "read, propose, draft" --> GOOG["Google Calendar<br/>+ Gmail"]
  AG -. optional .-> SL["Slack"]
  CH -- "speech in / out" --> DG["Deepgram"]
  CH -- "web push" --> SW
```

### How a message flows

```mermaid
sequenceDiagram
  participant U as You
  participant W as Web app
  participant E as eve channel
  participant A as Agent
  participant M as Supermemory
  participant G as Groq

  U->>W: "Plan my Saturday"
  W->>E: POST message (token)
  E->>E: verify token, rate-limit, set user scope
  E->>A: start turn
  A->>M: recall facts for this user
  A->>G: prompt + facts + tools
  G-->>A: tool call (calendar_list_events)
  A->>A: run tool, feed result back
  G-->>A: reply + mood tag
  A-->>W: NDJSON stream
  W->>U: avatar shows mood, reply is shown and spoken
```

Writes such as `create_calendar_event` or `auto_rule_add` pause the turn and send an approval card to the app. The turn resumes only after you tap Approve.

### Design decisions

- **Approval before every write.** Calendar events and recurring rules go through eve's approval flow. Mail is draft-only by design: there is no send tool.
- **Per-user scope everywhere.** Each request runs in the signed-in user's scope, so memory, rules, Google tokens and push subscriptions never cross accounts.
- **Small prompt, few tools.** Groq's free tier allows about 8k tokens a minute, so eve's built-in shell, file and fetch tools are disabled and memory results are trimmed before they reach the model.
- **Learning loop.** Every exchange, approval and rejection goes into a per-user log. The 02:30 job reads it and asks the model to update, merge or forget facts. The model weights don't change; the profile does.
- **One deploy, no separate frontend host.** The Vite build is embedded into the agent (`scripts/embed-web.mjs`), and the `home` channel serves it at `/`.

### Repository layout

```
agent/
  agent.ts                 model, context window, workflow retention
  instructions.md          personality, rules, mood tags
  channels/                HTTP surface: eve (chat), account, voice, jobs, home
  tools/                   calendar, Gmail (search + drafts), recurring rules, Slack
  schedules/               02:30 memory review · 06:30 rules · 07:00 brief · Sun 18:00 weekly
  memory/                  Supermemory adapter and the learning log
  lib/                     accounts, auth, Google OAuth, push, rate limits, storage, festivals
web/
  src/App.ts               session, routing between sign-in and home
  src/pages/               AuthScreen, Home (chat, voice, approvals, settings)
  src/components/          Avatar (animated face), FxLayer (celebrations)
  src/platform/            API client, voice capture, photo crop
  public/                  manifest, service worker, icons
scripts/embed-web.mjs      bundles web/dist into agent/lib/web-assets.ts
demo/                      demo video and the scripts that produced it
```

## Run it yourself

### Requirements

- Node.js 24
- A Groq API key (free). Everything else is optional and switches on when its key is set.

### Local

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
npm run dev
```

Open http://localhost:2000. To run the morning brief without waiting for 07:00:

```bash
curl -X POST "http://localhost:2000/eve/v1/dev/schedules/morning-brief"
```

### Tests

`scripts/e2e.mjs` checks a running Juno end to end:
- the app files
- sign-up, sign-in and rate limits
- settings and photo upload
- voice in both directions
- the jobs endpoint
- chat with follow-ups
- an approval
- memory recall
- that one account can't see another's memory or conversations

It uses the real model, memory and voice services, and creates throwaway accounts, so point it at a local server or a preview, not production.

```bash
BASE_URL=http://localhost:2000 CRON_SECRET=<your secret> npm run test:e2e
```

Checks for services that aren't configured (Google, push) report SKIP rather than FAIL.

### Deploy to Vercel

Microphone access and notifications need HTTPS, so deploy it to use it on a phone.

1. Fork this repo and import it in Vercel.
2. Add a **private** Blob store (Storage → Create → Blob). This sets `BLOB_READ_WRITE_TOKEN`.
3. Add the variables from `.env.example` under Settings → Environment Variables. Set `APP_URL` to your address.
4. Push to `main`.

### Environment variables

| Variable | Needed for |
| --- | --- |
| `GROQ_API_KEY` (optional `GROQ_MODEL`) | Replies. **Required.** |
| `AUTH_SECRET` | Signing sign-in tokens. Falls back to `CRON_SECRET` if unset; changing it signs everyone out. |
| `APP_URL` | Google sign-in redirect and scheduled jobs |
| `CRON_SECRET` | Authorising the scheduled jobs |
| `SUPERMEMORY_API_KEY` | Long-term memory |
| `DEEPGRAM_API_KEY` | Voice |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Calendar and Gmail |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Push notifications (`npx web-push generate-vapid-keys`) |
| `BLOB_READ_WRITE_TOKEN` | Durable storage on Vercel |
| `SLACK_BOT_TOKEN`, `SLACK_CHANNEL_IDS` | Slack (optional) |
| `INVITE_REQUIRED`, `INVITE_CODE` | Restricting sign-up (off by default) |
| `RL_*` | Rate limits; see `.env.example` for defaults |

### Connect Google

1. In Google Cloud Console, create a project and enable the **Google Calendar API** and **Gmail API**.
2. On the OAuth consent screen, add the scopes `calendar.readonly`, `calendar.events`, `gmail.readonly` and `gmail.compose`. While the app is in *Testing*, add each person as a test user.
3. Create an OAuth client of type *Web application* with the redirect URI `<APP_URL>/eve/v1/google/callback`.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Each person then taps **Settings → Connect Google**.

### Install on a phone

- **iPhone:** open the site in Safari → Share → *Add to Home Screen* (notifications need iOS 16.4+).
- **Android:** open it in Chrome → menu → *Install app*.

## Limits and cost

Everything runs on free tiers at personal scale. Groq's free tier is the tight one, so Juno has built-in limits:

| Limit | Default |
| --- | --- |
| Chat messages per person | 10 a minute, 200 a day |
| Voice requests per person | 12 a minute |
| Failed sign-ins per username | 10 per 15 minutes |
| New accounts per IP | 5 an hour |
| Model turns across all users | 900 a day |

## Privacy

- Each person's memory, rules, Google token and push subscriptions are stored on their account and only returned to their own sign-in.
- Each conversation belongs to the account that started it. Every other account gets "not found" when it tries to read it, send to it, or answer its approvals.
- Passwords are hashed. Google refresh tokens, briefs and the learning log live in a private Blob store.
- Your messages and voice are sent to Groq and Deepgram; mail and calendar content reach the model when Juno reads them.
- Whoever controls the deployment's environment variables and storage can read stored data. Protect those accounts.
- Disconnect Google any time in Settings, or revoke access from your Google account.

## Roadmap

- Meeting prep: a short brief before each event with related mail threads
- Better recall ranking and a "what do you know about me" page with edit and delete

## What I learned

- Building an agent with eve, where tools, channels, schedules and memory are plain files in folders, and pausing a turn for the user's approval before any write.
- Fitting an assistant into a free tier: Groq allows about 8k tokens a minute, so I turned off built-in tools I did not need, kept only three memory tools and trimmed recalled facts before they reach the model.
- Keeping many users apart in one app by running every request in the signed-in user's scope, with scrypt password hashes and HMAC-signed tokens.
- Sending push notifications to an installed PWA on iPhone and Android with Web Push (VAPID keys) and a service worker.
- Shipping frontend and backend as one deploy by embedding the Vite build into the agent and serving it from a channel.

## License

MIT License with Claude Restriction. See [LICENSE](LICENSE).
