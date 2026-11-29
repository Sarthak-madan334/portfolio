import { NextRequest, NextResponse } from "next/server";

const MAX_REPORT_BYTES = 16 * 1024;
const MAX_REPORTS_PER_REQUEST = 10;

type CspViolation = {
  "violated-directive"?: unknown;
  effectiveDirective?: unknown;
  "blocked-uri"?: unknown;
  blockedURL?: unknown;
  disposition?: unknown;
};

function boundedString(value: unknown, maxLength = 100): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "unknown";
}

function blockedOrigin(value: unknown): string {
  if (typeof value !== "string") return "unknown";
  if (value === "inline" || value === "eval" || value === "self") return value;
  try {
    return new URL(value).origin;
  } catch {
    return "other";
  }
}

async function readBoundedBody(request: NextRequest): Promise<Uint8Array | null> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();

  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REPORT_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function POST(request: NextRequest) {
  const body = await readBoundedBody(request);
  if (!body) return new NextResponse(null, { status: 413 });

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  const entries = Array.isArray(payload) ? payload : [payload];
  for (const entry of entries.slice(0, MAX_REPORTS_PER_REQUEST)) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const violation = (record["csp-report"] ?? record.body ?? record) as CspViolation;
    if (!violation || typeof violation !== "object") continue;

    console.warn("CSP violation", {
      directive: boundedString(violation.effectiveDirective ?? violation["violated-directive"]),
      blockedOrigin: blockedOrigin(violation.blockedURL ?? violation["blocked-uri"]),
      disposition: boundedString(violation.disposition),
    });
  }

  return new NextResponse(null, { status: 204 });
}
