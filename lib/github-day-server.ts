import type { GitHubContributionDay, GitHubDayActivity, GitHubDayItem } from "@/lib/github-day";

const username = "Sarthak-madan334";
const githubApi = "https://api.github.com";
const pageSize = 100;
const maxPages = 2;
const searchResultLimit = 1_000;

export class GitHubApiRateLimitError extends Error {
  constructor(readonly retryAfter: string | null) {
    super("GitHub API rate limit exceeded");
    this.name = "GitHubApiRateLimitError";
  }
}

type PageInfo = { hasNextPage: boolean; endCursor: string | null };
export type CursorPage<T> = { nodes: T[]; totalCount: number; pageInfo: PageInfo };
type SearchResponse<T> = { total_count: number; incomplete_results: boolean; items: T[] };

type CommitResult = { html_url: string; commit: { message: string }; repository: { full_name: string } };
type SearchIssueResult = {
  html_url: string;
  title: string;
  repository_url: string;
  pull_request?: { merged_at?: string | null };
};
type GraphQLContribution<T> = {
  occurredAt: string;
  isRestricted?: boolean;
  url: string;
  [key: string]: unknown;
} & T;
type ContributionCollection = {
  hasAnyRestrictedContributions?: boolean;
  contributionCalendar: { weeks: { contributionDays: { date: string; contributionCount: number }[] }[] };
  commitContributionsByRepository: {
    repository: { nameWithOwner: string };
    contributions: CursorPage<{ occurredAt: string; commitCount: number; url: string }>;
  }[];
  issueContributions: CursorPage<GraphQLContribution<{
    issue: { title: string; url: string; repository: { nameWithOwner: string } };
  }>>;
  pullRequestContributions: CursorPage<GraphQLContribution<{
    pullRequest: { title: string; url: string; mergedAt: string | null; repository: { nameWithOwner: string } };
  }>>;
  pullRequestReviewContributions: CursorPage<GraphQLContribution<{
    repository: { nameWithOwner: string };
    pullRequest: { title: string; url: string };
    pullRequestReview: { url: string; state: string; submittedAt: string };
  }>>;
};
type GraphQLResponse<T> = { data?: T; errors?: { message: string }[] };

const dateOnly = (date: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

export function getGitHubActivityWindow(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const first = new Date(`${today}T00:00:00.000Z`);
  first.setUTCMonth(first.getUTCMonth() - 4, 1);
  return { firstDate: first.toISOString().slice(0, 10), today };
}

export function isValidGitHubDayDate(date: string, now = new Date()) {
  if (!dateOnly(date)) return false;
  const { firstDate, today } = getGitHubActivityWindow(now);
  return date >= firstDate && date <= today;
}

export function parsePublicCalendar(markup: string, firstDate: string, today: string): GitHubContributionDay[] {
  const days: GitHubContributionDay[] = [];
  const cells = /<td\b([^>]*\bdata-date="(\d{4}-\d{2}-\d{2})"[^>]*)><\/td>\s*<tool-tip\b([^>]*)>([\s\S]*?)<\/tool-tip>/g;
  let match: RegExpExecArray | null;
  while ((match = cells.exec(markup)) !== null) {
    const [, attributes, date, tooltipAttributes, text] = match;
    const cellId = attributes.match(/\bid="([^"]+)"/)?.[1];
    const tooltipId = tooltipAttributes.match(/\bfor="([^"]+)"/)?.[1];
    if (!cellId || cellId !== tooltipId || date < firstDate || date > today) continue;

    const tooltip = text.replace(/<[^>]*>/g, "").trim();
    const count = /no contributions/i.test(tooltip)
      ? 0
      : Number(tooltip.match(/([\d,]+)\s+contributions?/i)?.[1].replace(/,/g, ""));
    if (Number.isInteger(count) && count >= 0) days.push({ date, count });
  }
  return dedupeCalendarDays(days);
}

function dedupeCalendarDays(days: GitHubContributionDay[]) {
  return Array.from(new Map(days.map(day => [day.date, day])).values()).sort((a, b) => a.date.localeCompare(b.date));
}

export async function collectCursorPages<T>(
  firstPage: CursorPage<T>,
  fetchNextPage: (cursor: string) => Promise<CursorPage<T>>,
  pageLimit = maxPages,
) {
  const nodes = [...firstPage.nodes];
  const seenCursors = new Set<string>();
  let pageInfo = firstPage.pageInfo;
  let pageCount = 1;

  while (pageInfo.hasNextPage && pageInfo.endCursor && pageCount < pageLimit) {
    if (seenCursors.has(pageInfo.endCursor)) break;
    seenCursors.add(pageInfo.endCursor);
    const page = await fetchNextPage(pageInfo.endCursor);
    nodes.push(...page.nodes);
    pageInfo = page.pageInfo;
    pageCount++;
  }

  return {
    nodes,
    incomplete: pageInfo.hasNextPage || nodes.length < firstPage.totalCount,
  };
}

export async function collectNumberedPages<T>(
  firstPage: SearchResponse<T>,
  fetchPage: (page: number) => Promise<SearchResponse<T>>,
  pageLimit = maxPages,
) {
  const pagesNeeded = Math.min(pageLimit, Math.ceil(firstPage.total_count / pageSize));
  const items = [...firstPage.items];
  let incomplete = firstPage.incomplete_results;

  for (let pageNumber = 2; pageNumber <= pagesNeeded; pageNumber++) {
    const page = await fetchPage(pageNumber);
    items.push(...page.items);
    incomplete ||= page.incomplete_results;
  }

  const searchCeilingReached = pageLimit * pageSize >= searchResultLimit && items.length >= searchResultLimit;
  return { items, incomplete: incomplete || items.length < firstPage.total_count || searchCeilingReached };
}

export function dedupeGitHubDayItems(items: GitHubDayItem[]) {
  const unique = new Map<string, GitHubDayItem>();
  for (const item of items) unique.set(`${item.kind}:${item.url}`, item);
  return Array.from(unique.values()).sort((a, b) =>
    a.occurredAt.localeCompare(b.occurredAt) || a.repository.localeCompare(b.repository) || a.kind.localeCompare(b.kind),
  );
}

function repositoryFromUrl(url: string) {
  return url.split("/repos/")[1]?.replace(/\/$/, "") ?? "GitHub";
}

function item(
  kind: GitHubDayItem["kind"], repository: string, title: string, url: string, occurredAt: string,
): GitHubDayItem {
  return { kind, repository, title: title.split("\n", 1)[0].slice(0, 180), url, occurredAt };
}

async function graphQL<T>(token: string, query: string, variables: Record<string, unknown>, revalidate: number): Promise<T> {
  const response = await fetch(`${githubApi}/graphql`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "sarthak-portfolio",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ query, variables }),
    next: { revalidate },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL unavailable (${response.status})`);
  const body = await response.json() as GraphQLResponse<T>;
  if (body.errors?.length || !body.data) throw new Error("GitHub GraphQL returned an incomplete response");
  return body.data;
}

const calendarQuery = `query ActivityCalendar($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) { contributionsCollection(from: $from, to: $to) {
    contributionCalendar { weeks { contributionDays { date contributionCount } } }
  } }
}`;

const calendarAndDayQuery = `query ActivityDay($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) { contributionsCollection(from: $from, to: $to) {
    hasAnyRestrictedContributions
    contributionCalendar { weeks { contributionDays { date contributionCount } } }
    commitContributionsByRepository(maxRepositories: 100) {
      repository { nameWithOwner }
      contributions(first: 100) { nodes { occurredAt commitCount url } totalCount pageInfo { hasNextPage endCursor } }
    }
    issueContributions(first: 100) {
      nodes { occurredAt isRestricted issue { title url repository { nameWithOwner } } }
      totalCount pageInfo { hasNextPage endCursor }
    }
    pullRequestContributions(first: 100) {
      nodes { occurredAt isRestricted pullRequest { title url mergedAt repository { nameWithOwner } } }
      totalCount pageInfo { hasNextPage endCursor }
    }
    pullRequestReviewContributions(first: 100) {
      nodes { occurredAt isRestricted repository { nameWithOwner } pullRequest { title url } pullRequestReview { url state submittedAt } }
      totalCount pageInfo { hasNextPage endCursor }
    }
  } }
}`;

const connectionSelections = {
  issue: `issueContributions(first: 100, after: $after) {
    nodes { occurredAt isRestricted issue { title url repository { nameWithOwner } } }
    totalCount pageInfo { hasNextPage endCursor }
  }`,
  pullRequest: `pullRequestContributions(first: 100, after: $after) {
    nodes { occurredAt isRestricted pullRequest { title url mergedAt repository { nameWithOwner } } }
    totalCount pageInfo { hasNextPage endCursor }
  }`,
  review: `pullRequestReviewContributions(first: 100, after: $after) {
    nodes { occurredAt isRestricted repository { nameWithOwner } pullRequest { title url } pullRequestReview { url state submittedAt } }
    totalCount pageInfo { hasNextPage endCursor }
  }`,
} as const;

type ConnectionKind = keyof typeof connectionSelections;
type DayConnectionResult = { user: { contributionsCollection: Record<string, CursorPage<unknown>> } };

async function nextContributionPage(
  kind: ConnectionKind, date: string, cursor: string, token: string, revalidate: number,
) {
  const query = `query ActivityPage($login: String!, $from: DateTime!, $to: DateTime!, $after: String) {
    user(login: $login) { contributionsCollection(from: $from, to: $to) { ${connectionSelections[kind]} } }
  }`;
  const data = await graphQL<DayConnectionResult>(token, query, {
    login: username,
    from: `${date}T00:00:00Z`,
    to: `${date}T23:59:59Z`,
    after: cursor,
  }, revalidate);
  return data.user.contributionsCollection[`${kind === "pullRequest" ? "pullRequest" : kind === "review" ? "pullRequestReview" : "issue"}Contributions`] as CursorPage<unknown>;
}

type NumberedSearch<T> = { items: T[]; incomplete: boolean };

async function searchPage<T>(path: "commits" | "issues", query: string, page: number, revalidate: number) {
  const url = new URL(`${githubApi}/search/${path}`);
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", String(pageSize));
  url.searchParams.set("page", String(page));
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "sarthak-portfolio",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    next: { revalidate },
    signal: AbortSignal.timeout(10_000),
  });
  if ((response.status === 403 || response.status === 429) && (
    response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")
  )) {
    const resetAt = Number(response.headers.get("x-ratelimit-reset"));
    const retryAfter = response.headers.get("retry-after") ?? (
      Number.isFinite(resetAt) && resetAt > 0 ? String(Math.max(1, Math.ceil(resetAt - Date.now() / 1_000))) : null
    );
    throw new GitHubApiRateLimitError(retryAfter);
  }
  if (!response.ok) throw new Error(`GitHub search unavailable (${response.status})`);
  return response.json() as Promise<SearchResponse<T>>;
}

async function searchAll<T>(path: "commits" | "issues", query: string, revalidate: number): Promise<NumberedSearch<T>> {
  const firstPage = await searchPage<T>(path, query, 1, revalidate);
  return collectNumberedPages(firstPage, page => searchPage<T>(path, query, page, revalidate));
}

function calendarDaysFromGraphQL(collection: { contributionCalendar: ContributionCollection["contributionCalendar"] }) {
  return dedupeCalendarDays(collection.contributionCalendar.weeks.flatMap(week =>
    week.contributionDays.map(day => ({ date: day.date, count: day.contributionCount })),
  ));
}

async function fetchPublicCalendar(firstDate: string, today: string, revalidate: number) {
  const response = await fetch(`https://github.com/users/${username}/contributions?to=${today}`, {
    headers: { Accept: "text/html", "User-Agent": "sarthak-portfolio" },
    next: { revalidate },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub calendar unavailable (${response.status})`);
  const contributions = parsePublicCalendar(await response.text(), firstDate, today);
  if (!contributions.length) throw new Error("GitHub returned no contribution days");
  return contributions;
}

export async function getGitHubCalendarData(now = new Date()) {
  const window = getGitHubActivityWindow(now);
  const revalidate = 300;
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    try {
      const data = await graphQL<{ user: { contributionsCollection: { contributionCalendar: ContributionCollection["contributionCalendar"] } | null } | null }>(
        token,
        calendarQuery,
        { login: username, from: `${window.firstDate}T00:00:00Z`, to: `${window.today}T23:59:59Z` },
        revalidate,
      );
      const collection = data.user?.contributionsCollection;
      if (!collection) throw new Error("GitHub user calendar is missing");
      return { contributions: calendarDaysFromGraphQL(collection), ...window };
    } catch (error) {
      console.error("GitHub GraphQL calendar failed; trying public calendar", error);
    }
  }
  return { contributions: await fetchPublicCalendar(window.firstDate, window.today, revalidate), ...window };
}

function calendarDayCount(collection: ContributionCollection, date: string) {
  const day = collection.contributionCalendar.weeks.flatMap(week => week.contributionDays).find(item => item.date === date);
  if (!day || !Number.isInteger(day.contributionCount) || day.contributionCount < 0) {
    throw new Error("GitHub contribution calendar is missing the selected date");
  }
  return day.contributionCount;
}

function contributionItems(collection: ContributionCollection, date: string): { items: GitHubDayItem[]; incomplete: boolean } {
  const items: GitHubDayItem[] = [];
  let incomplete = !!collection.hasAnyRestrictedContributions;

  for (const group of collection.commitContributionsByRepository) {
    const connection = group.contributions;
    if (connection.pageInfo.hasNextPage || connection.nodes.length < connection.totalCount) incomplete = true;
    for (const contribution of connection.nodes) {
      if (!contribution.occurredAt.startsWith(date)) continue;
      const count = Math.max(0, contribution.commitCount);
      items.push(item(
        "commit",
        group.repository.nameWithOwner,
        `${count} commit${count === 1 ? "" : "s"}`,
        `https://github.com/${group.repository.nameWithOwner}/commits?author=${encodeURIComponent(username)}&since=${date}T00%3A00%3A00Z&until=${date}T23%3A59%3A59Z`,
        contribution.occurredAt,
      ));
    }
  }

  for (const contribution of collection.issueContributions.nodes) {
    if (contribution.isRestricted) { incomplete = true; continue; }
    if (contribution.occurredAt.startsWith(date)) {
      items.push(item("issue", contribution.issue.repository.nameWithOwner, contribution.issue.title, contribution.issue.url, contribution.occurredAt));
    }
  }

  for (const contribution of collection.pullRequestContributions.nodes) {
    if (contribution.isRestricted) { incomplete = true; continue; }
    if (contribution.occurredAt.startsWith(date)) {
      items.push(item("pull-request-opened", contribution.pullRequest.repository.nameWithOwner, contribution.pullRequest.title, contribution.pullRequest.url, contribution.occurredAt));
    }
    if (contribution.pullRequest.mergedAt?.startsWith(date)) {
      items.push(item("pull-request-merged", contribution.pullRequest.repository.nameWithOwner, contribution.pullRequest.title, contribution.pullRequest.url, contribution.pullRequest.mergedAt));
    }
  }

  for (const contribution of collection.pullRequestReviewContributions.nodes) {
    if (contribution.isRestricted) { incomplete = true; continue; }
    const reviewedAt = contribution.pullRequestReview.submittedAt || contribution.occurredAt;
    if (reviewedAt.startsWith(date)) {
      items.push(item(
        "pull-request-review",
        contribution.repository.nameWithOwner,
        `${contribution.pullRequestReview.state.toLowerCase()} review: ${contribution.pullRequest.title}`,
        contribution.pullRequestReview.url,
        reviewedAt,
      ));
    }
  }

  return { items, incomplete };
}

type IssueContribution = ContributionCollection["issueContributions"]["nodes"][number];
type PullRequestContribution = ContributionCollection["pullRequestContributions"]["nodes"][number];
type ReviewContribution = ContributionCollection["pullRequestReviewContributions"]["nodes"][number];

function contributionItemsFromPages(
  collection: ContributionCollection,
  date: string,
  issues: IssueContribution[],
  pullRequests: PullRequestContribution[],
  reviews: ReviewContribution[],
  paginationIncomplete: boolean,
): { items: GitHubDayItem[]; incomplete: boolean } {
  const normalizedCollection = {
    ...collection,
    issueContributions: { ...collection.issueContributions, nodes: issues },
    pullRequestContributions: { ...collection.pullRequestContributions, nodes: pullRequests },
    pullRequestReviewContributions: { ...collection.pullRequestReviewContributions, nodes: reviews },
  };
  const activity = contributionItems(normalizedCollection, date);
  const commitPaginationIncomplete = collection.commitContributionsByRepository.length >= 100 ||
    collection.commitContributionsByRepository.some(group => group.contributions.pageInfo.hasNextPage);
  return { items: activity.items, incomplete: activity.incomplete || paginationIncomplete || commitPaginationIncomplete };
}

function mergeItems(date: string, results: SearchIssueResult[]) {
  return results.flatMap(result => {
    const mergedAt = result.pull_request?.merged_at;
    if (mergedAt && !mergedAt.startsWith(date)) return [];
    return [item("pull-request-merged", repositoryFromUrl(result.repository_url), result.title, result.html_url, mergedAt ?? `${date}T00:00:00Z`)];
  });
}

function publicSearchItems(
  date: string,
  commits: NumberedSearch<CommitResult>,
  created: NumberedSearch<SearchIssueResult>,
  merged: NumberedSearch<SearchIssueResult>,
) {
  const issues = created.items.filter(result => !result.pull_request);
  const pullRequests = created.items.filter(result => !!result.pull_request);
  const items: GitHubDayItem[] = [
    ...commits.items.map(result => item("commit", result.repository.full_name, result.commit.message, result.html_url, `${date}T00:00:00Z`)),
    ...issues.map(result => item("issue", repositoryFromUrl(result.repository_url), result.title, result.html_url, `${date}T00:00:00Z`)),
    ...pullRequests.map(result => item("pull-request-opened", repositoryFromUrl(result.repository_url), result.title, result.html_url, `${date}T00:00:00Z`)),
    ...mergeItems(date, merged.items),
  ];
  return {
    items: dedupeGitHubDayItems(items),
    incomplete: commits.incomplete || created.incomplete || merged.incomplete,
  };
}

async function publicDayActivity(date: string, revalidate: number): Promise<GitHubDayActivity> {
  const [calendar, commits, created, merged] = await Promise.all([
    getGitHubCalendarData(),
    searchAll<CommitResult>("commits", `author:${username} author-date:${date}`, revalidate),
    searchAll<SearchIssueResult>("issues", `author:${username} created:${date}`, revalidate),
    searchAll<SearchIssueResult>("issues", `author:${username} is:pr merged:${date}`, revalidate),
  ]);
  const count = calendar.contributions.find(day => day.date === date)?.count;
  if (!Number.isInteger(count)) throw new Error("GitHub calendar is missing the selected date");
  const activity = publicSearchItems(date, commits, created, merged);
  return {
    date,
    calendarCount: count as number,
    items: activity.items,
    incomplete: activity.incomplete || !process.env.GITHUB_TOKEN,
    unavailableKinds: ["pull-request-review"],
  };
}

async function graphqlDayActivity(date: string, token: string, revalidate: number): Promise<GitHubDayActivity> {
  const data = await graphQL<{ user: { contributionsCollection: ContributionCollection | null } | null }>(
    token,
    calendarAndDayQuery,
    { login: username, from: `${date}T00:00:00Z`, to: `${date}T23:59:59Z` },
    revalidate,
  );
  const collection = data.user?.contributionsCollection;
  if (!collection) throw new Error("GitHub contribution details are missing");
  const calendarCount = calendarDayCount(collection, date);
  const [issues, pullRequests, reviews, mergedResults] = await Promise.all([
    collectCursorPages<IssueContribution>(collection.issueContributions, cursor => nextContributionPage("issue", date, cursor, token, revalidate) as Promise<CursorPage<IssueContribution>>),
    collectCursorPages<PullRequestContribution>(collection.pullRequestContributions, cursor => nextContributionPage("pullRequest", date, cursor, token, revalidate) as Promise<CursorPage<PullRequestContribution>>),
    collectCursorPages<ReviewContribution>(collection.pullRequestReviewContributions, cursor => nextContributionPage("review", date, cursor, token, revalidate) as Promise<CursorPage<ReviewContribution>>),
    searchAll<SearchIssueResult>("issues", `author:${username} is:pr merged:${date}`, revalidate),
  ]);
  const activity = contributionItemsFromPages(
    collection, date, issues.nodes, pullRequests.nodes, reviews.nodes,
    issues.incomplete || pullRequests.incomplete || reviews.incomplete,
  );
  return {
    date,
    calendarCount,
    items: dedupeGitHubDayItems([...activity.items, ...mergeItems(date, mergedResults.items)]),
    incomplete: activity.incomplete || mergedResults.incomplete,
    unavailableKinds: [],
  };
}

export async function getGitHubDayActivity(date: string): Promise<GitHubDayActivity> {
  if (!isValidGitHubDayDate(date)) throw new RangeError("Invalid activity date");
  const revalidate = date === getGitHubActivityWindow().today ? 300 : 3600;
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    try {
      return await graphqlDayActivity(date, token, revalidate);
    } catch (error) {
      if (error instanceof GitHubApiRateLimitError) throw error;
      console.error("GitHub GraphQL day details failed; using public search", error);
    }
  }
  return publicDayActivity(date, revalidate);
}
