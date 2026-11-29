import { afterEach, describe, expect, it, vi } from "vitest";
import { checkBloopRateLimit, enforceBloopRateLimit, getClientIdentifier } from "./bloop-rate-limit";

function limiter(success: boolean, reset = Date.now() + 30_000) {
  return { limit: vi.fn().mockResolvedValue({ success, limit: 10, remaining: 0, reset }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Bloop rate limiting", () => {
  it("allows a request under both limits", async () => {
    const client = limiter(true);
    const global = limiter(true);

    await expect(checkBloopRateLimit("client-hash", client, global)).resolves.toBeNull();
    expect(client.limit).toHaveBeenCalledWith("client-hash");
    expect(global.limit).toHaveBeenCalledWith("all");
  });

  it("rejects an over-limit client before checking the global limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const client = limiter(false, Date.now() + 2_500);
    const global = limiter(true);

    const response = await checkBloopRateLimit("client-hash", client, global);

    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe("3");
    expect(global.limit).not.toHaveBeenCalled();
  });

  it("rejects requests when the shared global limit is reached", async () => {
    const response = await checkBloopRateLimit("client-hash", limiter(true), limiter(false));

    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBeTruthy();
    await expect(response?.json()).resolves.toMatchObject({ error: "Bloop is temporarily busy. Please try again shortly." });
  });

  it("allows the client again after the rate-limit window resets", async () => {
    const client = {
      limit: vi.fn()
        .mockResolvedValueOnce({ success: false, limit: 10, remaining: 0, reset: Date.now() + 30_000 })
        .mockResolvedValueOnce({ success: true, limit: 10, remaining: 9, reset: Date.now() + 30_000 }),
    };
    const global = limiter(true);

    const limited = await checkBloopRateLimit("client-hash", client, global);
    const recovered = await checkBloopRateLimit("client-hash", client, global);

    expect(limited?.status).toBe(429);
    expect(recovered).toBeNull();
    expect(global.limit).toHaveBeenCalledTimes(1);
  });

  it("hashes the client address and fails closed when Redis is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const request = new Request("https://example.com/api/bloop", { headers: { "x-forwarded-for": "203.0.113.10" } });

    const identifier = getClientIdentifier(request);
    const response = await enforceBloopRateLimit(request);

    expect(identifier).toMatch(/^[a-f0-9]{64}$/);
    expect(identifier).not.toContain("203.0.113.10");
    expect(response?.status).toBe(503);
  });
});
