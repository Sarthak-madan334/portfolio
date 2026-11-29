import { afterEach, describe, expect, it, vi } from "vitest";
import { checkBloopRateLimit, enforceBloopRateLimit, getClientIdentifier } from "./bloop-rate-limit";

function atomicLimiter(result: number[] = [1, 0, Date.now() + 30_000]) {
  return { eval: vi.fn().mockResolvedValue(result) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Bloop rate limiting", () => {
  it("checks the client and global windows in one Redis operation", async () => {
    const redis = atomicLimiter();

    await expect(checkBloopRateLimit("client-hash", redis, 1_800_000)).resolves.toBeNull();

    expect(redis.eval).toHaveBeenCalledTimes(1);
    const [keys, args] = redis.eval.mock.calls[0];
    expect(keys).toHaveLength(4);
    expect(new Set(keys.map((key: string) => key.match(/\{[^}]+\}/)?.[0])).size).toBe(1);
    expect(keys[0]).toContain(":client:client-hash:3");
    expect(keys[1]).toContain(":client:client-hash:2");
    expect(keys[2]).toContain(":global:3");
    expect(keys[3]).toContain(":global:2");
    expect(args).toEqual(["10", "300", "1800000", "600000"]);
  });

  it("returns a client 429 and a retry delay from the atomic script result", async () => {
    const now = 1_800_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const redis = atomicLimiter([0, 1, now + 2_500]);

    const response = await checkBloopRateLimit("client-hash", redis, now);

    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe("3");
    await expect(response?.json()).resolves.toMatchObject({ error: "Too many requests. Please try again shortly." });
  });

  it("returns a global 429 when the shared bucket is exhausted", async () => {
    const redis = atomicLimiter([0, 2, Date.now() + 30_000]);

    const response = await checkBloopRateLimit("client-hash", redis);

    expect(response?.status).toBe(429);
    await expect(response?.json()).resolves.toMatchObject({ error: "Bloop is temporarily busy. Please try again shortly." });
  });

  it("uses a new bucket after a window boundary", async () => {
    const redis = atomicLimiter();
    const firstWindow = 1_800_000;
    const nextWindow = firstWindow + 600_000;

    await checkBloopRateLimit("client-hash", redis, firstWindow);
    await checkBloopRateLimit("client-hash", redis, nextWindow);

    const firstKeys = redis.eval.mock.calls[0][0];
    const nextKeys = redis.eval.mock.calls[1][0];
    expect(firstKeys[0]).not.toBe(nextKeys[0]);
    expect(nextKeys[0]).toContain(":client:client-hash:4");
    expect(nextKeys[1]).toContain(":client:client-hash:3");
  });

  it("keeps preview and production buckets separate", async () => {
    const redis = atomicLimiter();
    vi.stubEnv("VERCEL_ENV", "preview");
    await checkBloopRateLimit("client-hash", redis, 1_800_000);
    vi.stubEnv("VERCEL_ENV", "production");
    await checkBloopRateLimit("client-hash", redis, 1_800_000);

    const previewKeys = redis.eval.mock.calls[0][0];
    const productionKeys = redis.eval.mock.calls[1][0];
    expect(previewKeys[0]).toContain("{bloop-preview}");
    expect(productionKeys[0]).toContain("{bloop-production}");
  });

  it("hashes client addresses and fails closed when Redis errors or is unconfigured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const request = new Request("https://example.com/api/bloop", { headers: { "x-forwarded-for": "203.0.113.10" } });
    const identifier = getClientIdentifier(request);
    const missingConfig = await enforceBloopRateLimit(request);

    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.example");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
    const redisError = await enforceBloopRateLimit(request, () => ({ eval: vi.fn().mockRejectedValue(new Error("Redis down")) }));

    expect(identifier).toMatch(/^[a-f0-9]{64}$/);
    expect(identifier).not.toContain("203.0.113.10");
    expect(missingConfig?.status).toBe(503);
    expect(redisError?.status).toBe(503);
  });
});
