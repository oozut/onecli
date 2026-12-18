// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceRulesView } from "@/lib/api/v2-service-rules";

const serviceRulesApi = vi.hoisted(() => ({
  list: vi.fn(),
  exportBook: vi.fn(),
  importBook: vi.fn(),
}));
vi.mock("@/lib/api/v2-service-rules", async (real) => ({
  ...(await real<typeof import("@/lib/api/v2-service-rules")>()),
  ...serviceRulesApi,
}));

const orgRulesApi = vi.hoisted(() => ({
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/api/v2-org-rules", async (real) => ({
  ...(await real<typeof import("@/lib/api/v2-org-rules")>()),
  ...orgRulesApi,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { useChangeServiceRule, useServiceRules } =
  await import("./use-service-rules");
const { serviceRuleKeys: serviceRuleKeysFor } =
  await import("@/lib/api/v2-service-rules");
const { orgRuleKeys: orgRuleKeysFor } = await import("@/lib/api/v2-org-rules");
const { queryKeysFor } = await import("@/lib/api/keys");
const serviceRuleKeys = serviceRuleKeysFor(queryKeysFor({}));
const orgRuleKeys = orgRuleKeysFor(queryKeysFor({}));

const view = (id: string): ServiceRulesView => ({
  service: {
    id,
    name: "GitHub key",
    kind: "api_key",
    vaultId: "v1",
    hosts: ["api.github.com"],
  },
  rules: [],
});

const setup = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, invalidate, wrapper };
};

afterEach(() => {
  vi.clearAllMocks();
});

describe("a service rule write", () => {
  it("refreshes the rule lists of other services too", async () => {
    serviceRulesApi.list.mockImplementation(async (id: string) => view(id));
    orgRulesApi.update.mockResolvedValue({ id: "r1" });
    const { invalidate, wrapper } = setup();
    const { result } = renderHook(
      () => ({
        other: useServiceRules("svc-other"),
        change: useChangeServiceRule(),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.other.isSuccess).toBe(true));
    expect(serviceRulesApi.list).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.change.mutateAsync({
        id: "r1",
        name: "Ask issues",
        body: { enabled: false },
        done: "Rule switched off",
      });
    });

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: serviceRuleKeys.root(),
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: orgRuleKeys.root() });
    await waitFor(() => expect(serviceRulesApi.list).toHaveBeenCalledTimes(2));
    expect(serviceRulesApi.list).toHaveBeenLastCalledWith("svc-other");
  });
});
