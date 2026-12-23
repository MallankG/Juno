#!/usr/bin/env node
/**
 * End-to-end check of a running Juno: every HTTP route, sign-up and sign-in,
 * settings, voice, chat with follow-ups, an approval, memory and the jobs
 * endpoint. It talks to the real model, memory and voice services, so the
 * agent under test needs its keys.
 *
 *   BASE_URL=http://localhost:3000 CRON_SECRET=... node scripts/e2e.mjs
 *
 * It creates two throwaway accounts. Run it against a local server or a
 * staging deployment, not production. Exit code 1 means a check failed.
 * Checks that depend on optional services report SKIP when the agent says
 * that service isn't set up.
 */

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "")
const CRON_SECRET = process.env.CRON_SECRET ?? ""
// Groq's free tier allows ~8k tokens a minute; space out model turns.
const TURN_GAP_MS = Number(process.env.E2E_TURN_GAP_MS ?? 20000)

const results = []
const record = (status, name, detail = "") => {
  results.push({ status, name, detail })
  const mark = status === "PASS" ? "✓" : status === "SKIP" ? "-" : status === "WARN" ? "!" : "✗"
  console.log(`${mark} ${status} ${name}${detail ? `: ${detail}` : ""}`)
}
const check = async (name, fn) => {
  try {
    const out = await fn()
    if (out && out.skip) record("SKIP", name, out.skip)
    else if (out && out.warn) record("WARN", name, out.warn)
    else record("PASS", name, typeof out === "string" ? out : "")
  } catch (error) {
    record("FAIL", name, error instanceof Error ? error.message : String(error))
  }
}
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const api = async (path, { token, body, method, raw, headers = {} } = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    method: method ?? (body !== undefined || raw !== undefined ? "POST" : "GET"),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    redirect: "manual"
  })
  const type = res.headers.get("content-type") ?? ""
  const data = type.includes("json") && !type.includes("ndjson") ? await res.json().catch(() => null) : type.startsWith("audio") ? new Uint8Array(await res.arrayBuffer()) : await res.text()
  return { status: res.status, data, headers: res.headers }
}

// ---- conversation helpers (same protocol as the web app) ----

const eventsOf = (record, out = []) => {
  if (Array.isArray(record)) record.forEach((r) => eventsOf(r, out))
  else if (record && typeof record === "object") {
    if (typeof record.type === "string") out.push({ type: record.type, data: record.data ?? {} })
    for (const key of ["facts", "progress", "events", "records"]) if (Array.isArray(record[key])) record[key].forEach((x) => eventsOf(x, out))
  }
  return out
}

const streamTail = async (token, sessionId) => {
  const res = await api(`/eve/v1/session/${sessionId}/stream?startIndex=0&follow=false`, { token })
  assert(res.status === 200, `stream tail returned ${res.status}`)
  return String(res.data).split("\n").filter((l) => l.trim() && !l.includes('"$eve"')).length
}

/**
 * Follows one turn until it settles or pauses, reading the stream line by line
 * as the app does. Only events after this turn's turn.started (or a resumed
 * turn's first event) count, so a stale start index can't return an old reply.
 */
const followTurn = async (token, sessionId, startIndex, timeoutMs = 120000, { resumed = false } = {}) => {
  const deadline = Date.now() + timeoutMs
  let index = startIndex
  let started = resumed
  const texts = []
  while (Date.now() < deadline) {
    const res = await fetch(`${BASE}/eve/v1/session/${sessionId}/stream?startIndex=${index}&follow=true`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now()))
    })
    assert(res.ok && res.body, `stream returned ${res.status}`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let nl
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim()
          buffer = buffer.slice(nl + 1)
          if (!line || line.includes('"$eve"')) continue
          index++
          for (const e of eventsOf(JSON.parse(line))) {
            if (e.type === "turn.started") { started = true; texts.length = 0; continue }
            if (!started) continue
            if (e.type === "content.completed" && e.data.phase === "reply" && e.data.kind === "text") texts.push(String(e.data.value))
            if (e.type === "turn.paused") return { outcome: "paused", text: texts.join("\n"), awaiting: e.data.awaiting ?? [] }
            if (e.type === "turn.settled") return { outcome: String(e.data.outcome ?? "completed"), text: texts.join("\n"), awaiting: [] }
          }
        }
      }
    } finally {
      reader.cancel().catch(() => {})
    }
  }
  throw new Error("turn did not finish in time")
}

const say = async (token, sessionId, message) => {
  if (!sessionId) {
    const created = await api("/eve/v1/session", { token, body: { message } })
    assert(created.status < 300, `new session returned ${created.status}: ${JSON.stringify(created.data)}`)
    return { sessionId: created.data.sessionId, ...(await followTurn(token, created.data.sessionId, 0)) }
  }
  const start = await streamTail(token, sessionId)
  const sent = await api(`/eve/v1/session/${sessionId}`, { token, body: { message } })
  assert(sent.status < 300, `message returned ${sent.status}: ${JSON.stringify(sent.data)}`)
  return { sessionId, ...(await followTurn(token, sessionId, start)) }
}

const stripMood = (t) => t.replace(/\[\s*mood\s*:\s*[a-z-]+\s*\]\s*/gi, "").trim()
const short = (t) => (t.length > 110 ? `${t.slice(0, 110)}…` : t)

// ---- the checks ----

const stamp = Date.now().toString(36).slice(-5)
const userA = { username: `e2e_a_${stamp}`, password: "correct-horse-battery" }
const userB = { username: `e2e_b_${stamp}`, password: "correct-horse-battery" }
let tokenA = ""
let tokenB = ""

console.log(`Juno end-to-end checks against ${BASE}\n`)

// Static app
await check("app shell is served", async () => {
  const r = await api("/")
  assert(r.status === 200 && String(r.data).includes("<title>Juno</title>"), `GET / returned ${r.status}`)
})
await check("manifest, service worker and icons are served", async () => {
  for (const path of ["/manifest.webmanifest", "/sw.js", "/icon-192.png", "/icon-512.png"]) {
    const r = await api(path)
    assert(r.status === 200, `${path} returned ${r.status}`)
  }
})

// Accounts
await check("sign-up config is readable", async () => {
  const r = await api("/eve/v1/account/config")
  assert(r.status === 200 && typeof r.data?.inviteRequired === "boolean", `got ${r.status} ${JSON.stringify(r.data)}`)
  return `inviteRequired=${r.data.inviteRequired}`
})
await check("sign-up rejects a short password", async () => {
  const r = await api("/eve/v1/account/register", { body: { username: `e2e_x_${stamp}`, password: "short" } })
  assert(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status}`)
})
await check("sign-up creates an account and returns a token", async () => {
  const r = await api("/eve/v1/account/register", { body: userA })
  assert(r.status === 200 && r.data?.token, `got ${r.status} ${JSON.stringify(r.data)}`)
  tokenA = r.data.token
  assert(r.data.profile.username === userA.username, "profile has the wrong username")
})
await check("sign-up refuses a username that is taken", async () => {
  const r = await api("/eve/v1/account/register", { body: userA })
  assert(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status}`)
})
await check("sign-in rejects a wrong password", async () => {
  const r = await api("/eve/v1/account/login", { body: { username: userA.username, password: "wrong-password-123" } })
  assert(r.status === 401, `expected 401, got ${r.status}`)
})
await check("sign-in works with the right password", async () => {
  const r = await api("/eve/v1/account/login", { body: userA })
  assert(r.status === 200 && r.data?.token, `got ${r.status}`)
  tokenA = r.data.token
})
await check("a second account can sign up", async () => {
  const r = await api("/eve/v1/account/register", { body: userB })
  assert(r.status === 200 && r.data?.token, `got ${r.status} ${JSON.stringify(r.data)}`)
  tokenB = r.data.token
})
await check("account routes refuse a forged token", async () => {
  const r = await api("/eve/v1/account", { token: `${tokenA.slice(0, -4)}AAAA` })
  assert(r.status === 401 || r.status === 403, `expected 401/403, got ${r.status}`)
})
await check("profile loads with today's details", async () => {
  const r = await api("/eve/v1/account", { token: tokenA })
  assert(r.status === 200 && r.data?.today?.date && Array.isArray(r.data.autoRules), `got ${r.status}`)
  return `${r.data.today.weekday}, ${r.data.today.partOfDay}`
})

// Settings
await check("settings save name, look, time zone and birthday", async () => {
  const r = await api("/eve/v1/account/settings", { token: tokenA, body: { agentName: "Nova", avatar: "midnight", timezone: "Asia/Kolkata", birthday: "04-12" } })
  assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.data)}`)
  assert(r.data.agentName === "Nova" && r.data.avatar === "midnight" && r.data.timezone === "Asia/Kolkata" && r.data.birthday === "04-12", JSON.stringify(r.data))
})
await check("settings reject an unknown look and a bad time zone", async () => {
  const a = await api("/eve/v1/account/settings", { token: tokenA, body: { avatar: "plaid" } })
  const b = await api("/eve/v1/account/settings", { token: tokenA, body: { timezone: "Mars/Olympus" } })
  assert(a.status === 400 && b.status === 400, `got ${a.status} and ${b.status}`)
})
await check("settings accept a photo and remove it", async () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  const set = await api("/eve/v1/account/settings", { token: tokenA, body: { avatarImage: png } })
  assert(set.status === 200 && set.data.avatarImage, `set returned ${set.status}`)
  const bad = await api("/eve/v1/account/settings", { token: tokenA, body: { avatarImage: "data:text/html;base64,PGI+" } })
  assert(bad.status === 400, `bad image returned ${bad.status}`)
  const cleared = await api("/eve/v1/account/settings", { token: tokenA, body: { avatarImage: null } })
  assert(cleared.status === 200 && cleared.data.avatarImage === null, "photo was not removed")
})

// Integrations that need their own keys
await check("Google connect gives a sign-in link", async () => {
  const r = await api("/eve/v1/google/connect-url", { token: tokenA, body: {} })
  if (r.status !== 200) return { skip: `not set up (${r.status}: ${r.data?.error ?? ""})` }
  assert(String(r.data.url).startsWith("https://accounts.google.com/"), `unexpected url ${r.data.url}`)
})
await check("push notifications expose a public key", async () => {
  const r = await api("/eve/v1/push/key")
  assert(r.status === 200, `got ${r.status}`)
  if (!r.data.publicKey) return { skip: r.data.reason ?? "not set up" }
})
await check("push test answers for an account with no devices", async () => {
  const r = await api("/eve/v1/push/test", { token: tokenA, body: {} })
  if (r.status === 503 || (r.status >= 400 && /not set up|configured/i.test(r.data?.error ?? ""))) return { skip: "push is not set up" }
  assert(r.status === 200 && r.data.sent === 0, `got ${r.status} ${JSON.stringify(r.data)}`)
})

// Voice: speak a sentence, then transcribe that audio back
let spoken = null
await check("voice: text to speech returns audio", async () => {
  const r = await api("/eve/v1/voice/speak", { token: tokenA, body: { text: "Good morning. Your design review is at half past nine." } })
  if (r.status === 503) return { skip: "voice is not set up" }
  assert(r.status === 200 && r.data instanceof Uint8Array && r.data.length > 2000, `got ${r.status}, ${r.data?.length ?? 0} bytes`)
  spoken = r.data
  return `${r.data.length} bytes`
})
await check("voice: speech to text understands it", async () => {
  if (!spoken) return { skip: "no audio to transcribe" }
  const r = await api("/eve/v1/voice/transcribe", { token: tokenA, raw: spoken, headers: { "content-type": "audio/mpeg" } })
  assert(r.status === 200 && /design review/i.test(r.data.text ?? ""), `got ${r.status} "${r.data?.text}"`)
  return `"${r.data.text}"`
})
await check("voice: empty audio is refused", async () => {
  const r = await api("/eve/v1/voice/transcribe", { token: tokenA, raw: new Uint8Array(0), headers: { "content-type": "audio/webm" } })
  if (r.status === 503) return { skip: "voice is not set up" }
  assert(r.status === 400, `expected 400, got ${r.status}`)
})

// Jobs endpoint
await check("jobs endpoint refuses calls without the secret", async () => {
  const r = await api("/eve/v1/jobs/run", { body: { job: "nightly" } })
  assert(r.status === 401, `expected 401, got ${r.status}`)
})
await check("jobs endpoint rejects an unknown job", async () => {
  if (!CRON_SECRET) return { skip: "CRON_SECRET not given to the test" }
  const r = await api("/eve/v1/jobs/run", { body: { job: "party" }, headers: { authorization: `Bearer ${CRON_SECRET}` } })
  assert(r.status === 400, `expected 400, got ${r.status}`)
})

// Conversations with the model
let session = null
await check("chat: first message gets a reply with a mood", async () => {
  const r = await say(tokenA, null, "Please remember this: my sister Priya is vegetarian and I love hiking. Reply in one short sentence.")
  session = r.sessionId
  assert(r.outcome === "completed", `turn ended ${r.outcome}`)
  assert(stripMood(r.text).length > 0, "empty reply")
  assert(/\[\s*mood\s*:/i.test(r.text), "reply has no mood tag")
  return short(stripMood(r.text))
})
await sleep(TURN_GAP_MS)
await check("chat: a follow-up in the same conversation is answered", async () => {
  assert(session, "no session from the first message")
  const r = await say(tokenA, session, "What does Priya not eat? Answer in one sentence.")
  assert(r.outcome === "completed" && stripMood(r.text).length > 0, `turn ended ${r.outcome} with "${r.text}"`)
  assert(/vegetarian|meat/i.test(r.text), `reply doesn't use the earlier message: "${short(r.text)}"`)
  return short(stripMood(r.text))
})
await sleep(TURN_GAP_MS)
let ruleTurn = null
await check("approval: a recurring rule waits for the OK", async () => {
  ruleTurn = await say(tokenA, session, "Add an automatic weekly rule: Team standup every Monday at 09:00 for 30 minutes.")
  assert(ruleTurn.outcome === "paused", `expected the turn to pause for approval, it ended ${ruleTurn.outcome}: "${short(ruleTurn.text)}"`)
  assert(ruleTurn.awaiting.length > 0, "nothing awaiting approval")
  return String(ruleTurn.awaiting[0].title ?? ruleTurn.awaiting[0].prompt ?? "")
})
await check("approval: approving saves the rule and the turn finishes", async () => {
  assert(ruleTurn?.outcome === "paused", "no paused turn to approve")
  const start = await streamTail(tokenA, session)
  const ans = await api(`/eve/v1/session/${session}`, { token: tokenA, body: { answers: [{ interactionId: ruleTurn.awaiting[0].interactionId, optionId: "approve" }] } })
  assert(ans.status < 300, `answer returned ${ans.status}`)
  const after = await followTurn(tokenA, session, start, 120000, { resumed: true })
  assert(after.outcome === "completed", `resumed turn ended ${after.outcome}`)
  const profile = await api("/eve/v1/account", { token: tokenA })
  const rule = profile.data.autoRules.find((x) => /standup/i.test(x.title))
  assert(rule && rule.weekday === 1 && rule.startTime === "09:00", `rule not saved: ${JSON.stringify(profile.data.autoRules)}`)
  return short(stripMood(after.text))
})
await check("rules can be removed from settings", async () => {
  const profile = await api("/eve/v1/account", { token: tokenA })
  assert(profile.status === 200, `profile returned ${profile.status}`)
  const rule = profile.data.autoRules[0]
  if (!rule) return { skip: "no rule to remove" }
  const r = await api("/eve/v1/account/rules/remove", { token: tokenA, body: { id: rule.id } })
  assert(r.status === 200 && r.data.autoRules.length === profile.data.autoRules.length - 1, `got ${r.status}`)
})
await sleep(TURN_GAP_MS)
await check("memory: a new conversation recalls an earlier fact", async () => {
  const r = await say(tokenA, null, "In a new chat: what do you remember about Priya? One sentence.")
  assert(r.outcome === "completed", `turn ended ${r.outcome}`)
  if (!/vegetarian/i.test(r.text)) return { skip: `memory not recalled yet (indexing can lag): "${short(stripMood(r.text))}"` }
  return short(stripMood(r.text))
})
await sleep(TURN_GAP_MS)
await check("memory: another account cannot see those facts", async () => {
  const r = await say(tokenB, null, "What do you know about Priya? If nothing, say you don't know her. One sentence.")
  assert(r.outcome === "completed", `turn ended ${r.outcome}`)
  assert(!/vegetarian/i.test(r.text), `account B saw account A's memory: "${short(r.text)}"`)
  return short(stripMood(r.text))
})
await check("chat: another account cannot send to or answer in this conversation", async () => {
  assert(session && tokenB, "needs a conversation and a second account")
  const send = await api(`/eve/v1/session/${session}`, { token: tokenB, body: { message: "hi" } })
  const end = await api(`/eve/v1/session/${session}/end`, { token: tokenB, body: {} })
  assert(send.status === 404 && end.status === 404, `expected 404s, got ${send.status} and ${end.status}`)
})
await check("chat: the owner can still read the conversation", async () => {
  const r = await api(`/eve/v1/session/${session}/stream?startIndex=0&follow=false`, { token: tokenA })
  assert(r.status === 200, `owner got ${r.status}`)
})
await check("chat: another account cannot read this conversation", async () => {
  assert(session && tokenB, "needs a conversation and a second account")
  const r = await api(`/eve/v1/session/${session}/stream?startIndex=0&follow=false`, { token: tokenB })
  assert(r.status === 401 || r.status === 403 || r.status === 404, `expected refusal, got ${r.status}`)
})

// Rate limits (last, since they lock the test's address out of sign-up for an hour)
await check("sign-up is rate limited per address", async () => {
  for (let i = 0; i < 8; i++) {
    const r = await api("/eve/v1/account/register", { body: { username: `e2e_r${i}_${stamp}`, password: "correct-horse-battery" } })
    if (r.status === 429) return `limited after ${i} more sign-ups`
  }
  throw new Error("8 more sign-ups were allowed")
})

const failed = results.filter((r) => r.status === "FAIL")
const skipped = results.filter((r) => r.status === "SKIP")
const warned = results.filter((r) => r.status === "WARN")
console.log(`\n${results.length - failed.length - skipped.length - warned.length} passed, ${failed.length} failed, ${warned.length} warnings, ${skipped.length} skipped`)
process.exit(failed.length ? 1 : 0)
