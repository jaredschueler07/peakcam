import { randomUUID } from "node:crypto";

// Never log raw request paths, backend messages, details or stack traces here.
// Correlate client reports to the operation and a bounded diagnostic category.
export function publicFailure(code: "catalogue_unavailable" | "handler_failed", cause: unknown) {
  const requestId = randomUUID();
  const kind = cause instanceof TypeError ? "TypeError" : cause instanceof Error ? "Error" : "unknown";
  console.error("[public-api]", { requestId, code, kind });
  return { error: code, requestId };
}
