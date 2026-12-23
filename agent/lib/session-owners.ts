import { localDev, routeAuth, vercelOidc } from "eve/channels/auth";

import { accountAuth } from "./accounts";
import { readDoc, updateDoc } from "./store";

/**
 * Who owns each conversation.
 *
 * eve's own session routes (read the stream, send a message, answer an
 * approval, cancel, end...) only check that the caller is signed in. They do
 * not check that the session belongs to them. This module records the account
 * that created each session and refuses every other account.
 *
 * One small document per session, written once, so concurrent sign-ins never
 * overwrite each other's records.
 */

interface OwnerDoc {
  owner: string | null;
}

const docName = (sessionId: string) => `session-owner/${sessionId}`;

export async function ownerOf(sessionId: string): Promise<string | null> {
  return (await readDoc<OwnerDoc>(docName(sessionId), { owner: null })).owner;
}

/** Records the owner unless one is already set. Returns the owner after the call. */
export async function claimSession(sessionId: string, username: string): Promise<string> {
  return updateDoc<OwnerDoc, string>(docName(sessionId), { owner: null }, (doc) => {
    if (!doc.owner) doc.owner = username;
    return doc.owner;
  });
}

const SESSION_PATH = "/eve/v1/session";
const SESSION_ID_PARAMS = ["sessionId", "parentSessionId"] as const;

type Handler = (request: Request, ctx: { params?: Record<string, string | undefined> } & Record<string, unknown>) => Promise<Response> | Response;
interface HttpRoute {
  transport?: string;
  method: string;
  path: string;
  handler: Handler;
}

/** The signed-in person making this request, or null for service callers and failed sign-ins. */
async function personCalling(request: Request): Promise<string | null> {
  const result = await routeAuth(request, [accountAuth, localDev(), vercelOidc()]);
  if (result instanceof Response) return null;
  return result.principalType === "user" ? result.principalId : null;
}

const notFound = () => Response.json({ ok: false, error: "Session not found." }, { status: 404 });

/**
 * Wraps an eve channel's routes so each session is visible only to the account
 * that created it. Service callers (Vercel OIDC, local development) are not
 * people and keep full access. A session created before ownership was recorded
 * belongs to the first account that opens it.
 */
export function ownSessions<C extends { routes: readonly unknown[] }>(channel: C): C {
  const routes = (channel.routes as HttpRoute[]).map((route): HttpRoute => {
    if (route.transport === "websocket") return route;

    if (route.method === "POST" && route.path === SESSION_PATH) {
      return {
        ...route,
        handler: async (request, ctx) => {
          const who = await personCalling(request.clone());
          const response = await route.handler(request, ctx);
          if (who && response.status < 300) {
            const body = (await response.clone().json().catch(() => null)) as { sessionId?: unknown } | null;
            if (typeof body?.sessionId === "string") await claimSession(body.sessionId, who);
          }
          return response;
        },
      };
    }

    if (route.path.startsWith(`${SESSION_PATH}/:`)) {
      return {
        ...route,
        handler: async (request, ctx) => {
          const sessionId = SESSION_ID_PARAMS.map((key) => ctx.params?.[key]).find(Boolean);
          const who = sessionId ? await personCalling(request.clone()) : null;
          // No session id, a service caller or a failed sign-in: eve's own checks decide.
          if (sessionId && who) {
            const owner = (await ownerOf(sessionId)) ?? (await claimSession(sessionId, who));
            if (owner !== who) return notFound();
          }
          return route.handler(request, ctx);
        },
      };
    }

    return route;
  });
  return Object.assign(channel, { routes });
}
