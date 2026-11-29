import { createHash } from "node:crypto";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

type RateLimitResult = {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
};

type RateLimiter = { limit: (identifier: string) => Promise<RateLimitResult> };

const WINDOW = "10 m";
const CLIENT_REQUESTS_PER_WINDOW = 10;
const GLOBAL_REQUESTS_PER_WINDOW = 300;

let limiters: { client: RateLimiter; global: RateLimiter } | undefined;

function createLimiters() {
  const redis = Redis.fromEnv();
  return {
    client: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(CLIENT_REQUESTS_PER_WINDOW, WINDOW),
      prefix: "bloop:rate-limit:client",
    }),
    global: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(GLOBAL_REQUESTS_PER_WINDOW, WINDOW),
      prefix: "bloop:rate-limit:global",
    }),
  };
}

function getLimiters() {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    throw new Error("Bloop rate limiting is not configured.");
  }
  limiters ??= createLimiters();
  return limiters;
}

export function getClientIdentifier(request: Request): string | null {
  const forwardedFor = request.headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
  const ip = forwardedFor || (process.env.NODE_ENV !== "production" ? "local" : "");
  if (!ip) return null;

  // Do not store raw client IP addresses in Redis keys.
  return createHash("sha256").update(ip).digest("hex");
}

function tooManyRequests(result: RateLimitResult, scope: "client" | "global") {
  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
  return Response.json(
    { error: scope === "client" ? "Too many requests. Please try again shortly." : "Bloop is temporarily busy. Please try again shortly." },
    { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
  );
}

export async function checkBloopRateLimit(
  identifier: string,
  clientLimiter: RateLimiter,
  globalLimiter: RateLimiter,
): Promise<Response | null> {
  const clientResult = await clientLimiter.limit(identifier);
  if (!clientResult.success) return tooManyRequests(clientResult, "client");

  const globalResult = await globalLimiter.limit("all");
  if (!globalResult.success) return tooManyRequests(globalResult, "global");

  return null;
}

export async function enforceBloopRateLimit(request: Request): Promise<Response | null> {
  const identifier = getClientIdentifier(request);
  if (!identifier) {
    return Response.json({ error: "Bloop is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const configuredLimiters = getLimiters();
    return await checkBloopRateLimit(identifier, configuredLimiters.client, configuredLimiters.global);
  } catch {
    // Fail closed: never spend Groq quota when distributed rate limiting is unavailable.
    return Response.json({ error: "Bloop is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
