/** What went wrong in a call to golem serve, in words the app can branch on. */
export type GolemErrorKind =
  | "unauthorized" // 401: the key is missing, wrong or revoked
  | "not_found" // 404: no such run (or it is not this person's) or workflow
  | "invalid" // 400, 413, 415, 422: golem did not accept what the app sent
  | "conflict" // 409: an idempotency clash, or a run that is not waiting
  | "gone" // 410: the events asked for are no longer kept
  | "busy" // 429, 503: still refused after the retries
  | "server" // any other 5xx
  | "unreachable" // no answer at all
  | "unsupported"; // this client cannot do what was asked (chat over the socket)

export class GolemError extends Error {
  override readonly name = "GolemError";
  constructor(
    message: string,
    readonly kind: GolemErrorKind,
    /** HTTP status, 0 when there was no answer. */
    readonly status: number,
    /** golem's problem `code` (`answers_incomplete`, `budget_exceeded`, ...), or "" without one. */
    readonly code: string,
    /** golem's `request_id`, to quote when asking for help. */
    readonly requestId: string | null,
  ) {
    super(message);
  }
}

export type Problem = { code?: unknown; title?: unknown; detail?: unknown; request_id?: unknown };

function kindOf(status: number): GolemErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 410) return "gone";
  if (status === 429 || status === 503) return "busy";
  if (status >= 500) return "server";
  return "invalid";
}

/** A problem document (RFC 9457) as a typed error. `problem` is null when the body was not one. */
export function errorFromResponse(status: number, problem: Problem | null, header: string | null): GolemError {
  const code = typeof problem?.code === "string" ? problem.code : "";
  const requestId = typeof problem?.request_id === "string" ? problem.request_id : header;
  const said = [problem?.title, problem?.detail].filter((s): s is string => typeof s === "string" && s !== "").join(": ");
  const text =
    status === 401
      ? "golem refused the key: it is missing, wrong or revoked (check GOLEM_KEY)"
      : said || `golem answered ${status}`;
  return new GolemError(`${text}${code ? ` [${code}]` : ""}${requestId ? ` (request ${requestId})` : ""}`, kindOf(status), status, code, requestId);
}
