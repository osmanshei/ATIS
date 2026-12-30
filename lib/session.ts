import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

export const APP_SESSION_COOKIE = "atis_app_session_started_at";
export const APP_SESSION_DURATION_SECONDS = 6 * 60 * 60;
export const APP_SESSION_IDLE_TIMEOUT_SECONDS = 30 * 60;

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

  const nowSeconds = Math.floor(now / 1000).toString();
  const payload = `${nowSeconds}.${nowSeconds}.${sessionId}`;

  return `${payload}.${signSessionPayload(payload)}`;
}

function readValidSessionToken(
  value: string | undefined | null,
  sessionId: string | undefined | null,
  now = Date.now(),
) {
  if (!value || !sessionId) return null;

  const [issuedAtText, lastActivityText, tokenSessionId, providedSignature, ...extra] =
    value.split(".");

  if (
    extra.length > 0 ||
    !/^\d+$/.test(issuedAtText || "") ||
    !/^\d+$/.test(lastActivityText || "") ||
    tokenSessionId !== sessionId ||
    !/^[A-Za-z0-9_-]+$/.test(providedSignature || "")
  ) {
    return null;
  }

  const issuedAt = Number(issuedAtText);
  const lastActivity = Number(lastActivityText);
  const nowSeconds = Math.floor(now / 1000);

  if (
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(lastActivity) ||
    issuedAt <= 0 ||
    lastActivity < issuedAt ||
    issuedAt > nowSeconds ||
    lastActivity > nowSeconds ||
    nowSeconds - issuedAt >= APP_SESSION_DURATION_SECONDS ||
    nowSeconds - lastActivity >= APP_SESSION_IDLE_TIMEOUT_SECONDS
  ) {
    return null;
  }

  try {
    const expected = Buffer.from(
      signSessionPayload(`${issuedAtText}.${lastActivityText}.${tokenSessionId}`),
      "base64url",
    );
    const actual = Buffer.from(providedSignature, "base64url");

    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return null;
    }

    return { issuedAt, lastActivity, sessionId: tokenSessionId };
  } catch {
    return null;
  }
}

export function isAppSessionValid(
  value: string | undefined | null,
  sessionId: string | undefined | null,
  now = Date.now(),
) {
  return Boolean(readValidSessionToken(value, sessionId, now));
}

export function refreshAppSessionToken(
  value: string | undefined | null,
  sessionId: string | undefined | null,
  now = Date.now(),
) {
  const session = readValidSessionToken(value, sessionId, now);
  if (!session) return null;

  const payload = `${session.issuedAt}.${Math.floor(now / 1000)}.${session.sessionId}`;
  return `${payload}.${signSessionPayload(payload)}`;
}
