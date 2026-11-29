import { GitHubApiRateLimitError, getGitHubDayActivity, isValidGitHubDayDate } from "@/lib/github-day-server";

export async function GET(request: Request) {
  const date = new URL(request.url).searchParams.get("date") ?? "";
  if (!isValidGitHubDayDate(date)) {
    return Response.json({ error: "Invalid activity date." }, { status: 400 });
  }

  try {
    return Response.json(await getGitHubDayActivity(date));
  } catch (error) {
    if (error instanceof GitHubApiRateLimitError) {
      return Response.json(
        { error: "GitHub activity is temporarily rate-limited. Please try again later." },
        { status: 503, headers: { "Cache-Control": "no-store", ...(error.retryAfter ? { "Retry-After": error.retryAfter } : {}) } },
      );
    }
    console.error("Failed to load GitHub day details", error);
    return Response.json({ error: "Public activity details are temporarily unavailable." }, { status: 502 });
  }
}
