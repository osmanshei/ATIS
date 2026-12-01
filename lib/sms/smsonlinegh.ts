import "server-only";

import type { SmsCategory } from "@/lib/sms/recipients";

export type SmsDestination =
  | string
  | { number: string; values: Array<string | number> };

export type SmsProviderDestination = {
  id?: string;
  messageId?: string;
  to?: string;
  number?: string;
  status?: { id?: number | string; label?: string };
  messageCount?: number;
  reportDateTime?: string;
};

export class SmsOnlineGhError extends Error {
  disposition: "failed" | "unknown";

  constructor(message: string, disposition: "failed" | "unknown") {
    super(message);
    this.name = "SmsOnlineGhError";
    this.disposition = disposition;
  }
}

function getApiKey(): string {
  const key = process.env.SMS_ONLINE_GHANA_API_KEY?.trim();
  if (!key) {
    throw new SmsOnlineGhError(
      "SMSOnlineGH is not configured. Add the server-side API key in Vercel.",
      "failed",
    );
  }
  return key;
}

function getBaseUrl(): string {
  const raw = process.env.SMS_ONLINE_GHANA_BASE_URL || "https://api.smsonlinegh.com/v5";
  let parsed: URL;

  try {
    parsed = new URL(raw);
  } catch {
    throw new SmsOnlineGhError("The SMSOnlineGH API base URL is invalid.", "failed");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "api.smsonlinegh.com" ||
    parsed.pathname.replace(/\/+$/, "") !== "/v5"
  ) {
    throw new SmsOnlineGhError(
      "The SMSOnlineGH API base URL must be https://api.smsonlinegh.com/v5.",
      "failed",
    );
  }

  return parsed.origin + "/v5";
}

export function getSmsSender(category: SmsCategory): string {
  const expected = category === "fee" ? "ATIS FEES" : "ATIS_GH";
  const configured =
    category === "fee"
      ? process.env.SMS_ONLINE_GHANA_FEES_SENDER
      : process.env.SMS_ONLINE_GHANA_GENERAL_SENDER;
  const sender = (configured || expected).trim();

  if (sender !== expected || sender.length > 11) {
    throw new SmsOnlineGhError(
      "The configured SMS sender ID does not match the approved ATIS sender for this message category.",
      "failed",
    );
  }

  return sender;
}

function providerDestinations(data: any): SmsProviderDestination[] {
  if (Array.isArray(data?.destinations)) return data.destinations;
  if (Array.isArray(data?.messages)) {
    return data.messages.flatMap((message: any) =>
      Array.isArray(message?.destinations) ? message.destinations : [],
    );
  }
  return [];
}

async function parseProviderResponse(response: Response): Promise<any> {
  let payload: any;

  try {
    payload = await response.json();
  } catch {
    throw new SmsOnlineGhError(
      "SMSOnlineGH returned an unreadable response. The final submission status is uncertain.",
      "unknown",
    );
  }

  if (!response.ok) {
    const disposition = response.status >= 500 ? "unknown" : "failed";
    throw new SmsOnlineGhError(
      "SMSOnlineGH returned HTTP " + response.status + ".",
      disposition,
    );
  }

  const handshake = payload?.handshake;
  if (Number(handshake?.id) !== 0 || handshake?.label !== "HSHK_OK") {
    const label = String(handshake?.label || "Unknown provider response");
    throw new SmsOnlineGhError("SMSOnlineGH rejected the request (" + label + ").", "failed");
  }

  return payload;
}

export async function submitSmsBatch(args: {
  category: SmsCategory;
  text: string;
  destinations: SmsDestination[];
}): Promise<{
  batchId: string | null;
  destinations: SmsProviderDestination[];
}> {
  const apiKey = getApiKey();
  const baseUrl = getBaseUrl();
  const sender = getSmsSender(args.category);

  const body = {
    text: args.text,
    type: 0,
    sender,
    destinations: args.destinations,
  };

  let response: Response;
  try {
    response = await fetch(baseUrl + "/message/sms/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: "key " + apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
      cache: "no-store",
    });
  } catch {
    throw new SmsOnlineGhError(
      "The connection to SMSOnlineGH was interrupted. The submission status is uncertain; check the message history before attempting another send.",
      "unknown",
    );
  }

  const payload = await parseProviderResponse(response);
  const data = payload?.data || {};
  const batchId = data.batch || data.reference || null;

  return {
    batchId: batchId ? String(batchId) : null,
    destinations: providerDestinations(data),
  };
}

export async function getSmsDeliveryReport(batchId: string): Promise<SmsProviderDestination[]> {
  const apiKey = getApiKey();
  const baseUrl = getBaseUrl();
  const body = new URLSearchParams({ key: apiKey, reference: batchId });

  let response: Response;
  try {
    response = await fetch(baseUrl + "/report/message/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
  } catch {
    throw new SmsOnlineGhError(
      "The delivery report could not be reached. Existing delivery statuses have not been changed.",
      "unknown",
    );
  }

  const payload = await parseProviderResponse(response);
  return providerDestinations(payload?.data || {});
}


export async function getSmsCreditBalance(): Promise<{
  balance: number;
  model: string;
  currencyName: string | null;
  currencyCode: string | null;
}> {
  const apiKey = getApiKey();
  const baseUrl = getBaseUrl();

  let response: Response;
  try {
    response = await fetch(baseUrl + "/report/balance", {
      method: "GET",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        Authorization: "key " + apiKey,
      },
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    });
  } catch {
    throw new SmsOnlineGhError(
      "The SMSOnlineGH credit balance could not be reached.",
      "unknown",
    );
  }

  const payload = await parseProviderResponse(response);
  const data = payload?.data || {};
  const balance = Number(data.balance);

  if (!Number.isFinite(balance)) {
    throw new SmsOnlineGhError("SMSOnlineGH returned an invalid credit balance.", "unknown");
  }

  return {
    balance,
    model: String(data.model || "quantity"),
    currencyName: data.currencyName ? String(data.currencyName) : null,
    currencyCode: data.currencyCode ? String(data.currencyCode) : null,
  };
}
