// src/core/actionResult.ts

/**
 * What a change to the host answers, whichever channel asked for it (an MQTT command or
 * the admin WebSocket action): `ok`, and when it is false a `failed` code and a `detail`
 * (the host's own message, or the field at fault). Codes, never sentences: the caller
 * words them in its user's language. A refusal is an answer, not an exception.
 */
export interface ActionResult {
  ok: boolean;
  failed?: string;
  detail?: string;
  [key: string]: unknown;
}

export const failure = (failed: string, detail?: string): ActionResult =>
  ({ ok: false, failed, ...(detail !== undefined && { detail }) });
