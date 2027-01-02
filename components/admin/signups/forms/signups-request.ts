import { signupsErrorMessage } from "@/lib/signups/rpc-errors";

// Browser calls to /api/admin/signups/**. Every result is either the JSON body or a contract
// error with the same copy the server uses; a network failure is its own code so the screen can
// keep the admin's work and offer a retry.

export type SignupsIssue = { path: string; message: string };

/** `body` is the whole answer of a failed request, for the few that carry more than an error. */
export type SignupsRequestResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code: string; message: string; issues: SignupsIssue[]; body?: unknown };

export async function signupsRequest<T>(
  path: `/api/admin/signups/${string}`,
  init: { method: "GET" | "POST" | "PUT"; body?: unknown } = { method: "GET" },
): Promise<SignupsRequestResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method,
      cache: "no-store",
      headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      message: "We could not reach Onzio. Check your connection; your changes are still here.",
      issues: [],
    };
  }
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: { code?: unknown; message?: unknown; issues?: unknown } })
    | null;
  if (response.ok && payload) return { ok: true, status: response.status, data: payload };
  const error = payload?.error;
  const code = typeof error?.code === "string" ? error.code : "DATABASE_OPERATION_FAILED";
  return {
    ok: false,
    status: response.status,
    code,
    message: typeof error?.message === "string" ? error.message : signupsErrorMessage(code),
    issues: Array.isArray(error?.issues) ? (error.issues as SignupsIssue[]) : [],
    body: payload,
  };
}

/**
 * One operation id per submit action, reused when the admin retries the same action with the same
 * payload (so a retry after a lost response replays the stored receipt instead of acting twice),
 * and replaced as soon as the action or its payload changes or the action succeeds.
 */
export function createOperationTracker() {
  let current: { key: string; id: string } | null = null;
  return {
    idFor(action: string, payload: unknown): string {
      const key = `${action}:${JSON.stringify(payload)}`;
      if (current?.key !== key) current = { key, id: crypto.randomUUID() };
      return current.id;
    },
    settle() {
      current = null;
    },
  };
}

export type OperationTracker = ReturnType<typeof createOperationTracker>;
