export type GitHubDayItem = {
  kind: "commit" | "pull-request-opened" | "pull-request-merged" | "pull-request-review" | "issue";
  repository: string;
  title: string;
  url: string;
  occurredAt: string;
};

export type GitHubDayActivity = {
  date: string;
  items: GitHubDayItem[];
  calendarCount: number;
  incomplete: boolean;
  unavailableKinds: GitHubDayItem["kind"][];
};

export type GitHubContributionDay = { date: string; count: number; level?: number };
