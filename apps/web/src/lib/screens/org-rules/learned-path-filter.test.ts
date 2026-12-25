import { describe, expect, it } from "vitest";
import type { LearnedPath } from "@/lib/api/v2-learning";
import {
  filterLearnedPaths,
  isFilteringLearnedPaths,
  NO_LEARNED_PATH_FILTER,
  learnedDomains,
  learnedServices,
  matchingLearnedDomains,
  matchingLearnedServices,
} from "./learned-path-filter";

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
  lastSeenAt: "2026-01-01T00:00:00.000Z",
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

const PATHS = [
  path({
    host: "api.github.com",
    pathPattern: "/repos/*/issues",
    services: [{ id: "k1", name: "GitHub prod" }],
  }),
  path({
    host: "api.stripe.com",
    pathPattern: "/v1/charges",
    services: [
      { id: "k2", name: "Stripe key" },
      { id: "k1", name: "GitHub prod" },
    ],
  }),
];

describe("learned path filters", () => {
  it("lists the distinct domains sorted", () => {
    expect(learnedDomains(PATHS)).toEqual(["api.github.com", "api.stripe.com"]);
  });

  it("lists each key or app name once, even across services with the same name", () => {
    const withDuplicates = [
      ...PATHS,
      path({
        host: "api.github.com",
        pathPattern: "/repos/*/pulls",
        services: [
          { id: "k3", name: "gitHub  prod" },
          { id: "k4", name: "GitHub prod" },
        ],
      }),
    ];
    expect(learnedServices(withDuplicates)).toEqual([
      { key: "github prod", name: "GitHub prod" },
      { key: "stripe key", name: "Stripe key" },
    ]);
  });

  it("collapses whitespace in the displayed key or app name", () => {
    expect(
      learnedServices([
        path({
          host: "api.github.com",
          pathPattern: "/repos/*/issues",
          services: [{ id: "k1", name: "  GitHub   prod  " }],
        }),
      ]),
    ).toEqual([{ key: "github prod", name: "GitHub prod" }]);
  });

  it("lists each domain once, ignoring case, a port and a final dot", () => {
    const withDuplicates = [
      ...PATHS,
      path({ host: "API.GitHub.com:443", pathPattern: "/a" }),
      path({ host: "api.github.com.", pathPattern: "/b" }),
    ];
    expect(learnedDomains(withDuplicates)).toEqual([
      "api.github.com",
      "api.stripe.com",
    ]);
  });

  it("filters by domain", () => {
    expect(
      filterLearnedPaths(PATHS, {
        domain: "api.github.com",
        service: null,
      }).map((one) => one.key),
    ).toEqual(["api.github.com /repos/*/issues"]);
  });

  it("filters by key or app", () => {
    expect(
      filterLearnedPaths(PATHS, {
        domain: null,
        service: "github prod",
      }).map((one) => one.key),
    ).toEqual(["api.github.com /repos/*/issues", "api.stripe.com /v1/charges"]);
  });

  it("combines domain and key or app", () => {
    expect(
      filterLearnedPaths(PATHS, {
        domain: "api.stripe.com",
        service: "github prod",
      }).map((one) => one.key),
    ).toEqual(["api.stripe.com /v1/charges"]);
  });

  it("narrows domains and keys or apps by what is typed", () => {
    const domains = ["api.github.com", "api.stripe.com", "api.linear.app"];
    expect(matchingLearnedDomains(domains, "git")).toEqual(["api.github.com"]);
    expect(matchingLearnedDomains(domains, "hub")).toEqual(["api.github.com"]);
    expect(matchingLearnedDomains(domains, "githb")).toEqual([
      "api.github.com",
    ]);
    expect(matchingLearnedDomains(domains, "API stripe")).toEqual([
      "api.stripe.com",
    ]);
    expect(matchingLearnedDomains(domains, "")).toEqual(domains);
    const services = [
      { key: "github prod", name: "GitHub prod" },
      { key: "stripe key", name: "Stripe key" },
    ];
    expect(matchingLearnedServices(services, "prod")).toEqual([
      { key: "github prod", name: "GitHub prod" },
    ]);
    expect(matchingLearnedServices(services, "git")).toEqual([
      { key: "github prod", name: "GitHub prod" },
    ]);
    expect(matchingLearnedServices(services, "gihub")).toEqual([
      { key: "github prod", name: "GitHub prod" },
    ]);
    expect(matchingLearnedServices(services, "key")).toEqual([
      { key: "stripe key", name: "Stripe key" },
    ]);
    expect(matchingLearnedServices(services, "missing")).toEqual([]);
  });

  it("matches domains and names regardless of case or spacing", () => {
    const paths = [
      ...PATHS,
      path({
        host: "API.Stripe.com:443.",
        pathPattern: "/v1/refunds",
        services: [{ id: "k9", name: "GitHub   prod" }],
      }),
    ];
    expect(
      filterLearnedPaths(paths, {
        domain: "api.stripe.com",
        service: "github prod",
      }).map((one) => one.key),
    ).toEqual([
      "api.stripe.com /v1/charges",
      "API.Stripe.com:443. /v1/refunds",
    ]);
  });

  it("tells no filter from a filter with no matches", () => {
    expect(isFilteringLearnedPaths(NO_LEARNED_PATH_FILTER)).toBe(false);
    expect(
      isFilteringLearnedPaths({ domain: "api.stripe.com", service: null }),
    ).toBe(true);
    expect(
      filterLearnedPaths(PATHS, { domain: null, service: "missing" }),
    ).toEqual([]);
  });
});
