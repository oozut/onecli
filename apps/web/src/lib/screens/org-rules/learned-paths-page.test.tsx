// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { LearnedPath } from "@/lib/api/v2-learning";

const learningApi = vi.hoisted(() => ({ list: vi.fn(), accept: vi.fn() }));
vi.mock("@/lib/api/v2-learning", async (real) => ({
  ...(await real<typeof import("@/lib/api/v2-learning")>()),
  ...learningApi,
}));

const { LearnedPathsPage } = await import("./learned-paths-page");

const path = (
  over: Partial<LearnedPath> & { host: string; pathPattern: string },
): LearnedPath => ({
  key: `${over.host} ${over.pathPattern}`,
  methods: ["GET"],
  requests: 1,
  distinctPaths: 1,
  examplePath: over.pathPattern,
  vaultIds: ["v1"],
  serviceIds: [],
  services: [],
  firstSeenAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-02T00:00:00.000Z",
  results: {
    allowed: 1,
    blocked: 0,
    approval: 0,
    rateLimited: 0,
    unknown: 0,
  },
  governedBy: null,
  ...over,
});

const GOVERNED = {
  ruleId: "r1",
  ruleName: "Allow GitHub repos",
  scope: "organization" as const,
  action: "allow" as const,
  requireApproval: false,
};

const PATHS = [
  path({
    host: "api.github.com",
    pathPattern: "/repos/*/issues",
    requests: 12,
    services: [{ id: "k1", name: "GitHub prod" }],
    governedBy: GOVERNED,
  }),
  path({
    host: "api.stripe.com",
    pathPattern: "/v1/charges",
    requests: 5,
    services: [{ id: "k2", name: "Stripe key" }],
  }),
  path({
    host: "api.github.com",
    pathPattern: "/repos/*/pulls",
    requests: 4,
    services: [{ id: "k1", name: "GitHub prod" }],
  }),
];

const show = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <LearnedPathsPage orgId="org-1" />
    </QueryClientProvider>,
  );
};

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
  vi.clearAllMocks();
  learningApi.list.mockResolvedValue({ data: PATHS });
});

describe("all learned paths page", () => {
  it(
    "groups by key or app, busiest first, then switches to domain",
    { timeout: 15000 },
    async () => {
      learningApi.list.mockResolvedValue({ data: PATHS });
      show();
      await screen.findByRole("heading", { name: "GitHub prod" });
      const headings = screen.getAllByRole("heading", { level: 3 });
      expect(headings.map((heading) => heading.textContent)).toEqual([
        "GitHub prod",
        "Stripe key",
      ]);
      expect(
        screen.getByText("2 paths · 16 requests · 1 applied · 1 not applied"),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", {
          name: "Allow api.github.com/repos/*/issues",
        }),
      ).toBeNull();

      const grouping = screen.getByRole("group", { name: "Group paths by" });
      await userEvent.click(
        within(grouping).getByRole("button", { name: "Domain" }),
      );
      const domainHeadings = screen.getAllByRole("heading", { level: 3 });
      expect(domainHeadings.map((heading) => heading.textContent)).toEqual([
        "api.github.com",
        "api.stripe.com",
      ]);
    },
  );

  it(
    "filters by status and typed words, and accepts an unapplied path",
    { timeout: 15000 },
    async () => {
      learningApi.list.mockResolvedValue({ data: PATHS });
      learningApi.accept.mockResolvedValue({
        id: "r9",
        name: "Ask api.stripe.com/v1/charges",
        action: "allow",
        requireApproval: true,
      });
      show();
      await screen.findByRole("heading", { name: "GitHub prod" });
      const statusGroup = screen.getByRole("group", {
        name: "Filter by status",
      });
      await userEvent.click(
        within(statusGroup).getByRole("button", { name: /^Already applied/ }),
      );
      expect(
        screen.queryByRole("button", {
          name: "Allow api.github.com/repos/*/issues",
        }),
      ).toBeNull();
      expect(screen.queryByRole("heading", { name: "Stripe key" })).toBeNull();

      const search = screen.getByRole("searchbox", {
        name: "Search paths, domains, keys or apps",
      });
      await userEvent.clear(search);
      await userEvent.type(search, "stripe");
      await userEvent.click(screen.getByRole("button", { name: /^All \(/ }));
      await userEvent.click(
        await screen.findByRole("button", {
          name: "Allow api.stripe.com/v1/charges",
        }),
      );
      await waitFor(() => expect(learningApi.accept).toHaveBeenCalledTimes(1));
      expect(learningApi.accept.mock.calls[0]?.[0]).toMatchObject({
        hostPattern: "api.stripe.com",
        pathPattern: "/v1/charges",
        action: "allow",
        vaultIds: ["v1"],
      });
    },
  );

  it(
    "keeps partial and Levenshtein search matches",
    { timeout: 15000 },
    async () => {
      learningApi.list.mockResolvedValue({ data: PATHS });
      show();
      await screen.findByRole("heading", { name: "GitHub prod" });
      const search = screen.getByRole("searchbox", {
        name: "Search paths, domains, keys or apps",
      });
      await userEvent.type(search, "git");
      expect(
        screen.getByRole("heading", { name: "GitHub prod" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Stripe key" })).toBeNull();
      expect(
        screen.getByRole("button", {
          name: "Allow api.github.com/repos/*/pulls",
        }),
      ).toBeInTheDocument();

      await userEvent.clear(search);
      await userEvent.type(search, "gihub");
      expect(
        screen.getByRole("heading", { name: "GitHub prod" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Stripe key" })).toBeNull();

      await userEvent.clear(search);
      await userEvent.type(search, "strpe");
      expect(
        screen.getByRole("heading", { name: "Stripe key" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "GitHub prod" })).toBeNull();

      await userEvent.clear(search);
      await userEvent.type(search, "puls");
      expect(
        screen.getByRole("heading", { name: "GitHub prod" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Stripe key" })).toBeNull();

      await userEvent.clear(search);
      await userEvent.type(search, "charges");
      expect(
        screen.getByRole("heading", { name: "Stripe key" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "GitHub prod" })).toBeNull();
    },
  );

  it(
    "filters grouped paths to the matching group",
    { timeout: 15000 },
    async () => {
      learningApi.list.mockResolvedValue({ data: PATHS });
      show();
      await screen.findByRole("heading", { name: "GitHub prod" });
      await userEvent.click(
        screen.getByRole("combobox", { name: "Filter learned paths" }),
      );
      const search = await screen.findByRole("combobox", {
        name: "Find a domain or key",
      });
      await userEvent.type(search, "stripe");
      expect(screen.queryByRole("option", { name: "GitHub prod" })).toBeNull();
      expect(
        screen.getByRole("heading", { name: "GitHub prod" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("combobox", { name: "Filter learned paths" }),
      ).toHaveAttribute("title", "All domains · All keys and apps");
      await userEvent.click(
        await screen.findByRole("option", { name: "Stripe key" }),
      );
      expect(
        screen.getByRole("heading", { name: "Stripe key" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "GitHub prod" })).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: "Allow api.github.com/repos/*/pulls",
        }),
      ).toBeNull();
      const box = screen.getByRole("searchbox", {
        name: "Search paths, domains, keys or apps",
      });
      await userEvent.type(box, "gihub");
      expect(
        await screen.findByRole("heading", { name: "GitHub prod" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Stripe key" })).toBeNull();
      expect(
        screen.getByRole("combobox", { name: "Filter learned paths" }),
      ).toHaveAttribute("title", "All domains · All keys and apps");
      await userEvent.clear(box);
      expect(
        await screen.findByRole("heading", { name: "Stripe key" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "GitHub prod" }),
      ).toBeInTheDocument();
    },
  );
});
