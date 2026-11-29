import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, getCspHeaderName } from "./content-security-policy";

function directive(policy: string, name: string) {
  return policy.split("; ").find((part) => part.startsWith(`${name} `)) ?? "";
}

describe("Content Security Policy", () => {
  it("uses a per-response nonce without allowing inline scripts in production", () => {
    const policy = buildContentSecurityPolicy("fresh-nonce", false);
    const scripts = directive(policy, "script-src");

    expect(scripts).toContain("'nonce-fresh-nonce'");
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(policy).toContain("style-src-attr 'unsafe-inline'");
    expect(policy).toContain("object-src 'none'");
  });

  it("allows eval only in development", () => {
    const scripts = directive(buildContentSecurityPolicy("dev-nonce", true), "script-src");

    expect(scripts).toContain("'unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-inline'");
  });

  it("starts Vercel previews in report-only mode", () => {
    expect(getCspHeaderName({ VERCEL_ENV: "preview" })).toBe("Content-Security-Policy-Report-Only");
  });

  it("enforces the policy when explicitly enabled, including on previews", () => {
    expect(getCspHeaderName({ VERCEL_ENV: "preview", CSP_ENFORCE: "true" })).toBe("Content-Security-Policy");
  });

  it("allows report-only staging outside Vercel previews and enforces by default", () => {
    expect(getCspHeaderName({ CSP_REPORT_ONLY: "true" })).toBe("Content-Security-Policy-Report-Only");
    expect(getCspHeaderName({ VERCEL_ENV: "production" })).toBe("Content-Security-Policy");
  });
});
