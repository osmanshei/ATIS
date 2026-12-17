import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

export const APP_SESSION_COOKIE = "atis_app_session_started_at";
export const APP_SESSION_DURATION_SECONDS = 6 * 60 * 60;

function getSessionSigningSecret() {
  const secret =
    process.env.ATIS_SESSION_SIGNING_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!secret) {
    throw new Error("A server-side ATIS session signing secret is not configured.");
  }

  return secret;
}

function signSessionPayload(payload: string) {
  return createHmac("sha256", getSessionSigningSecret())
    .update(`atis-session-v1:${payload}`, "utf8")
    .digest("base64url");
}

export function createAppSessionToken(sessionId: string, now = Date.now()) {
  if (!sessionId || sessionId.includes(".")) {
    throw new Error("A valid Supabase session ID is required.");
  }

  const issuedAt = Math.floor(now / 1000).toString();
  const payload = `${issuedAt}.${sessionId}`;

  return `${payload}.${signSessionPayload(payload)}`;
}

export function isAppSessionValid(
  value: string | undefined | null,
  sessionId: string | undefined | null,
  now = Date.now(),
) {
  if (!value || !sessionId) return false;

  const [issuedAtText, tokenSessionId, providedSignature, ...extra] =
    value.split(".");

  if (
    extra.length > 0 ||
    !/^\d+$/.test(issuedAtText || "") ||
    tokenSessionId !== sessionId ||
    !/^[A-Za-z0-9_-]+$/.test(providedSignature || "")
  ) {
    return false;
  }

  const issuedAt = Number(issuedAtText);
  const nowSeconds = Math.floor(now / 1000);

  if (
    !Number.isSafeInteger(issuedAt) ||
    issuedAt <= 0 ||
    issuedAt > nowSeconds ||
    nowSeconds - issuedAt >= APP_SESSION_DURATION_SECONDS
  ) {
    return false;
  }

  try {
    const expected = Buffer.from(
      signSessionPayload(`${issuedAtText}.${tokenSessionId}`),
      "base64url",
    );
    const actual = Buffer.from(providedSignature, "base64url");

    return (
      actual.length === expected.length &&
      timingSafeEqual(actual, expected)
    );
  } catch {
    return false;
  }
}
