import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";

const WINDOW_MS = 10 * 60 * 1000;
const CLIENT_REQUESTS_PER_WINDOW = 10;
const GLOBAL_REQUESTS_PER_WINDOW = 300;

const rateLimitScript = `
local clientCurrentKey = KEYS[1]
local clientPreviousKey = KEYS[2]
local globalCurrentKey = KEYS[3]
local globalPreviousKey = KEYS[4]
local clientLimit = tonumber(ARGV[1])
local globalLimit = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local window = tonumber(ARGV[4])

local function takeToken(currentKey, previousKey, limit)
  local currentCount = tonumber(redis.call("GET", currentKey)) or 0
  local previousCount = tonumber(redis.call("GET", previousKey)) or 0
  local elapsed = now % window
  local weightedPrevious = math.floor((1 - elapsed / window) * previousCount)

  if weightedPrevious + currentCount >= limit then
    return false
  end

  local newCount = redis.call("INCRBY", currentKey, 1)
  if newCount == 1 then
    redis.call("PEXPIRE", currentKey, window * 2 + 1000)
  end
  return true
end

local reset = (math.floor(now / window) + 1) * window
if not takeToken(clientCurrentKey, clientPreviousKey, clientLimit) then
  return {0, 1, reset}
end
if not takeToken(globalCurrentKey, globalPreviousKey, globalLimit) then
  return {0, 2, reset}
end
return {1, 0, reset}
`;

type AtomicRateLimiter = {
  eval: (keys: string[], args: string[]) => Promise<number[]>;
};

let limiter: AtomicRateLimiter | undefined;

function getLimiter(): AtomicRateLimiter {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    throw new Error("Bloop rate limiting is not configured.");
  }
  if (!limiter) {
    limiter = Redis.fromEnv().createScript<number[]>(rateLimitScript);
  }
  return limiter;
}

function environmentPrefix() {
  const environment = process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";
  return `bloop:{bloop-${environment}}`;
}

export function getClientIdentifier(request: Request): string | null {
  const forwardedFor = request.headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
  const ip = forwardedFor || (process.env.NODE_ENV !== "production" ? "local" : "");
  if (!ip) return null;

  // Keep raw client IP addresses out of Redis keys.
  return createHash("sha256").update(ip).digest("hex");
}

function tooManyRequests(reset: number, scope: "client" | "global") {
  const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  return Response.json(
    { error: scope === "client" ? "Too many requests. Please try again shortly." : "Bloop is temporarily busy. Please try again shortly." },
    { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
  );
}

export async function checkBloopRateLimit(
  identifier: string,
  atomicLimiter: AtomicRateLimiter,
  now = Date.now(),
): Promise<Response | null> {
  const window = Math.floor(now / WINDOW_MS);
  const prefix = environmentPrefix();
  const keys = [
    `${prefix}:client:${identifier}:${window}`,
    `${prefix}:client:${identifier}:${window - 1}`,
    `${prefix}:global:${window}`,
    `${prefix}:global:${window - 1}`,
  ];
  const result = await atomicLimiter.eval(keys, [
    String(CLIENT_REQUESTS_PER_WINDOW),
    String(GLOBAL_REQUESTS_PER_WINDOW),
    String(now),
    String(WINDOW_MS),
  ]);

  const [allowed, scope, reset] = result;
  if (
    result.length !== 3 ||
    result.some((value) => !Number.isFinite(value)) ||
    ![0, 1].includes(allowed) ||
    (allowed === 1 ? scope !== 0 : ![1, 2].includes(scope))
  ) {
    throw new Error("Unexpected Bloop rate-limit response.");
  }

  if (allowed === 1) return null;
  return tooManyRequests(reset, scope === 1 ? "client" : "global");
}

export async function enforceBloopRateLimit(
  request: Request,
  limiterProvider: () => AtomicRateLimiter = getLimiter,
): Promise<Response | null> {
  const identifier = getClientIdentifier(request);
  if (!identifier) {
    return Response.json({ error: "Bloop is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  try {
    return await checkBloopRateLimit(identifier, limiterProvider());
  } catch {
    // Fail closed: never spend Groq quota when distributed rate limiting is unavailable.
    return Response.json({ error: "Bloop is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
