import { getGitHubCalendarData } from "@/lib/github-day-server";

export async function GET() {
  try {
    return Response.json(await getGitHubCalendarData(), {
      headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=300" },
    });
  } catch (error) {
    console.error("Failed to load GitHub contribution data", error);
    return Response.json(
      { error: "GitHub activity is temporarily unavailable." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
