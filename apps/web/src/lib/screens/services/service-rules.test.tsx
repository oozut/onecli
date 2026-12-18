// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceRulesView } from "@/lib/api/v2-service-rules";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  exportBook: vi.fn(),
  importBook: vi.fn(),
}));
vi.mock("@/lib/api/v2-service-rules", async (original) => ({
  ...(await original<typeof import("@/lib/api/v2-service-rules")>()),
  list: api.list,
  exportBook: api.exportBook,
  importBook: api.importBook,
}));

const orgRulesApi = vi.hoisted(() => ({
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/api/v2-org-rules", async (original) => ({
  ...(await original<typeof import("@/lib/api/v2-org-rules")>()),
  update: orgRulesApi.update,
  remove: orgRulesApi.remove,
}));

const meApi = vi.hoisted(() => ({ role: "admin" as "admin" | "member" }));
vi.mock("@/lib/api/me", async (original) => ({
  ...(await original<typeof import("@/lib/api/me")>()),
  get: async () => ({
    user: {
      id: "u1",
      email: "demo@example.com",
      name: "Demo",
      signsInWithEmail: true,
    },
    organizations: [
      {
        id: "org1",
        name: "Org",
        slug: "org",
        role: meApi.role,
        logoUrl: null,
      },
    ],
    activeOrganizationId: "org1",
  }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { ServiceRules } = await import("./service-rules");

const VIEW: ServiceRulesView = {
  service: {
    id: "svc1",
    name: "GitHub key",
    kind: "api_key",
    vaultId: "v1",
    hosts: ["api.github.com"],
  },
  rules: [
    {
      id: "r1",
      name: "Allow issues",
      description: null,
      source: "custom",
      enabled: true,
      action: "allow",
      requireApproval: false,
      rateLimit: null,
      rateLimitWindow: null,
      conditions: null,
      identities: [],
      targets: [
        {
          kind: "network",
          label: "api.github.com/repos/*/issues",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
          method: null,
        },
      ],
    },
    {
      id: "r2",
      name: "Ask issues",
      description: null,
      source: "custom",
      enabled: true,
      action: "allow",
      requireApproval: true,
      rateLimit: 600,
      rateLimitWindow: "hour",
      conditions: [{ target: "body", operator: "contains", text: "urgent" }],
      identities: [
        { type: "user", id: "u1" },
        { type: "group", id: "g1" },
      ],
      targets: [
        {
          kind: "network",
          label: "api.github.com/repos/*/issues",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
          method: null,
        },
      ],
    },
    {
      id: "r3",
      name: "Refuse pulls",
      description: null,
      source: "custom",
      enabled: true,
      action: "block",
      requireApproval: false,
      rateLimit: null,
      rateLimitWindow: null,
      conditions: null,
      identities: [],
      targets: [
        {
          kind: "network",
          label: "api.github.com/repos/*/pulls",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/pulls",
          method: null,
        },
      ],
    },
  ],
};

const renderSection = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ServiceRules orgId="org1" serviceId="svc1" serviceName="GitHub key" />
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  meApi.role = "admin";
  api.list.mockResolvedValue(VIEW);
  api.exportBook.mockResolvedValue({
    openapi: "3.1.0",
    info: {
      title: "OneCLI rule book: GitHub key",
      version: "1.0.0",
      description: "",
    },
    paths: {},
    "x-onecli-rule-book": {
      schema: "onecli.service-rules/v2",
      exportedAt: "2026-01-03T00:00:00.000Z",
      service: {
        name: "GitHub key",
        kind: "api_key",
        hosts: ["api.github.com"],
      },
      rules: [],
    },
  });
  orgRulesApi.update.mockResolvedValue({ id: "r1" });
  orgRulesApi.remove.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("ServiceRules", () => {
  it("lists the rules that decide the service with their levels and targets", async () => {
    renderSection();
    const row = (await screen.findByText("Ask issues")).closest("li");
    expect(row).not.toBeNull();
    expect(within(row!).getByText("Ask first")).toBeInTheDocument();
    expect(within(row!).getByText("600 per hour")).toBeInTheDocument();
    expect(
      within(row!).getByText("api.github.com/repos/*/issues"),
    ).toBeInTheDocument();
    expect(
      within(row!).getByText(
        'When the body contains "urgent" · For 1 person and 1 group',
      ),
    ).toBeInTheDocument();
    expect(within(row!).getByText("stored, not applied")).toBeInTheDocument();
    const pulls = screen.getByText("Refuse pulls").closest("li");
    expect(pulls).not.toBeNull();
    expect(within(pulls!).getByText("Refuse")).toBeInTheDocument();
    expect(screen.getByText("3 rules")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
  });

  it("searches by name or target and filters by level", async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findByText("Ask issues");
    const search = screen.getByRole("searchbox", { name: "Search rules" });
    await user.type(search, "pulls");
    expect(screen.queryByText("Ask issues")).not.toBeInTheDocument();
    expect(screen.getByText("Refuse pulls")).toBeInTheDocument();
    expect(screen.getByText("Showing 1 of 3 rules")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("Ask issues")).toBeInTheDocument();

    const levels = screen.getByRole("group", { name: "Filter by level" });
    await user.click(within(levels).getByRole("button", { name: "Ask first" }));
    expect(screen.getByText("Ask issues")).toBeInTheDocument();
    expect(screen.queryByText("Allow issues")).not.toBeInTheDocument();
    expect(screen.getByText("Showing 1 of 3 rules")).toBeInTheDocument();
  });

  it("changes a rule's level only after the confirm", async () => {
    const user = userEvent.setup();
    renderSection();
    const row = (await screen.findByText("Allow issues")).closest("li");
    await user.click(within(row!).getByRole("radio", { name: "Refuse" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText("Make Allow issues refuse?"),
    ).toBeInTheDocument();
    expect(orgRulesApi.update).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Make refuse" }),
    );
    expect(orgRulesApi.update).toHaveBeenCalledWith("r1", {
      action: "block",
      requireApproval: false,
    });
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(1));
  });

  it("keeps a stored limit when a rule is made Refuse", async () => {
    const user = userEvent.setup();
    renderSection();
    const row = (await screen.findByText("Ask issues")).closest("li");
    await user.click(within(row!).getByRole("radio", { name: "Refuse" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(/Its limit \(600 per hour\) is kept/),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Make refuse" }),
    );
    expect(orgRulesApi.update).toHaveBeenCalledWith("r2", {
      action: "block",
      requireApproval: false,
    });
  });

  it("disables Export when the service has no path rules", async () => {
    api.list.mockResolvedValueOnce({
      service: {
        id: "svc2",
        name: "GitHub",
        kind: "app",
        vaultId: "v1",
        hosts: ["api.github.com"],
      },
      rules: [
        {
          id: "r1",
          name: "Ask tools",
          description: null,
          source: "custom",
          enabled: true,
          action: "allow",
          requireApproval: true,
          rateLimit: null,
          rateLimitWindow: null,
          conditions: null,
          identities: [],
          targets: [
            {
              kind: "app",
              label: "github tools: list_issues",
              hostPattern: null,
              pathPattern: null,
              method: null,
            },
          ],
        },
      ],
    });
    renderSection();
    await screen.findByText("Ask tools");
    const exportButton = screen.getByRole("button", { name: "Export" });
    expect(exportButton).toBeDisabled();
    expect(exportButton).toHaveAttribute(
      "title",
      "No path rules to export yet",
    );
  });

  it("hides the rule controls from a member", async () => {
    meApi.role = "member";
    renderSection();
    await screen.findByText("Allow issues");
    expect(
      screen.queryByRole("button", { name: "Import" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete Allow issues" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Only an organization admin can change these rules."),
    ).toBeInTheDocument();
  });
});
