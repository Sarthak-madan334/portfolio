import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectCursorPages,
  collectNumberedPages,
  dedupeGitHubDayItems,
  GitHubApiRateLimitError,
  getGitHubDayActivity,
  getGitHubActivityWindow,
  getGitHubCalendarData,
  isValidGitHubDayDate,
  parsePublicCalendar,
  type CursorPage,
} from "./github-day-server";
import type { GitHubDayItem } from "./github-day";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GitHub activity date window", () => {
  it("uses UTC day boundaries even when India has crossed into the next date", () => {
    const now = new Date("2026-11-29T20:00:00.000Z");
    expect(getGitHubActivityWindow(now)).toEqual({ firstDate: "2026-07-01", today: "2026-11-29" });
    expect(isValidGitHubDayDate("2026-11-29", now)).toBe(true);
    expect(isValidGitHubDayDate("2026-11-30", now)).toBe(false);
    expect(isValidGitHubDayDate("2026-06-30", now)).toBe(false);
  });

  it("accepts valid leap days and rejects invalid or noncanonical dates", () => {
    const now = new Date("2024-03-01T00:30:00.000Z");
    expect(isValidGitHubDayDate("2024-02-29", now)).toBe(true);
    expect(isValidGitHubDayDate("2023-02-29", now)).toBe(false);
    expect(isValidGitHubDayDate("2024-2-09", now)).toBe(false);
  });
});

describe("public contribution calendar parsing", () => {
  it("parses zero days and contribution counts within the requested date range", () => {
    const markup = [
      '<td id="day-zero" data-date="2026-07-01"></td><tool-tip for="day-zero">No contributions</tool-tip>',
      '<td id="day-active" data-date="2026-07-02"></td><tool-tip for="day-active">12 contributions</tool-tip>',
      '<td id="day-outside" data-date="2026-06-30"></td><tool-tip for="day-outside">5 contributions</tool-tip>',
    ].join("");
    expect(parsePublicCalendar(markup, "2026-07-01", "2026-11-29")).toEqual([
      { date: "2026-07-01", count: 0 },
      { date: "2026-07-02", count: 12 },
    ]);
  });

  it("ignores mismatched tooltip IDs and duplicate dates", () => {
    const markup = [
      '<td id="day-a" data-date="2026-07-01"></td><tool-tip for="day-b">7 contributions</tool-tip>',
      '<td id="day-c" data-date="2026-07-02"></td><tool-tip for="day-c">3 contributions</tool-tip>',
      '<td id="day-c" data-date="2026-07-02"></td><tool-tip for="day-c">3 contributions</tool-tip>',
    ].join("");
    expect(parsePublicCalendar(markup, "2026-07-01", "2026-11-29")).toEqual([
      { date: "2026-07-02", count: 3 },
    ]);
  });

  it("reports missing public calendar data instead of returning a false empty calendar", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html></html>")));
    await expect(getGitHubCalendarData(new Date("2026-11-29T12:00:00.000Z")))
      .rejects.toThrow("GitHub returned no contribution days");
  });

  it("surfaces GitHub search rate limits with the retry delay", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    const today = new Date().toISOString().slice(0, 10);
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (String(input).startsWith("https://github.com/users/")) {
        const markup = `<td id="today" data-date="${today}"></td><tool-tip for="today">2 contributions</tool-tip>`;
        return Promise.resolve(new Response(markup));
      }
      return Promise.resolve(new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 429,
        headers: { "Retry-After": "42" },
      }));
    }));
    await expect(getGitHubDayActivity(today)).rejects.toMatchObject({
      name: "GitHubApiRateLimitError",
      retryAfter: "42",
    });
  });
});

describe("GitHub activity paging and deduplication", () => {
  it("collects cursor pages and reports when the page cap leaves results behind", async () => {
    const first: CursorPage<number> = {
      nodes: [1], totalCount: 3, pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
    };
    const complete = await collectCursorPages(first, async () => ({
      nodes: [2, 3], totalCount: 3, pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
    }));
    expect(complete).toEqual({ nodes: [1, 2, 3], incomplete: false });

    const partial = await collectCursorPages(first, async () => ({
      nodes: [2], totalCount: 3, pageInfo: { hasNextPage: true, endCursor: "cursor-2" },
    }), 2);
    expect(partial).toEqual({ nodes: [1, 2], incomplete: true });
  });

  it("collects numbered search pages and identifies partial search results", async () => {
    const first = {
      total_count: 150,
      incomplete_results: false,
      items: Array.from({ length: 100 }, (_, index) => index),
    };
    const result = await collectNumberedPages(first, async page => ({
      total_count: 150,
      incomplete_results: false,
      items: page === 2 ? Array.from({ length: 50 }, (_, index) => index + 100) : [],
    }));
    expect(result.items).toHaveLength(150);
    expect(result.incomplete).toBe(false);

    const capped = await collectNumberedPages({ ...first, total_count: 350 }, async page => ({
      total_count: 350,
      incomplete_results: false,
      items: page === 2 ? Array.from({ length: 100 }, (_, index) => index + 100) : [],
    }));
    expect(capped.items).toHaveLength(200);
    expect(capped.incomplete).toBe(true);
  });

  it("marks GitHub's 1,000-result search ceiling as incomplete", async () => {
    const first = {
      total_count: 1_000,
      incomplete_results: false,
      items: Array.from({ length: 100 }, (_, index) => index),
    };
    const result = await collectNumberedPages(first, async page => ({
      total_count: 1_000,
      incomplete_results: false,
      items: Array.from({ length: 100 }, (_, index) => (page - 1) * 100 + index),
    }), 10);
    expect(result.items).toHaveLength(1_000);
    expect(result.incomplete).toBe(true);
  });

  it("removes duplicate events but preserves distinct opened and merged events for one PR", () => {
    const pullRequest: GitHubDayItem = {
      kind: "pull-request-opened", repository: "owner/repo", title: "Improve activity", url: "https://github.com/owner/repo/pull/1", occurredAt: "2026-07-01T10:00:00Z",
    };
    const merged: GitHubDayItem = { ...pullRequest, kind: "pull-request-merged", occurredAt: "2026-07-01T12:00:00Z" };
    expect(dedupeGitHubDayItems([pullRequest, pullRequest, merged])).toEqual([pullRequest, merged]);
  });
});
