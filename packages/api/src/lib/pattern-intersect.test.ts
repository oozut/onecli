import { describe, expect, it } from "vitest";
import { hostMatches, pathMatches } from "./path-match";
import {
  hostPatternsIntersect,
  pathPatternsIntersect,
} from "./pattern-intersect";

/** Each pair is proven to match the witness by the gateway matchers first. */
const HOST_OVERLAPS: readonly [string, string, string][] = [
  ["api.github.com", "api.github.com", "api.github.com"],
  ["API.GITHUB.COM", "api.github.com", "api.github.com"],
  ["api.github.com", "*.github.com", "api.github.com"],
  ["api-*.example.com", "*.example.com", "api-x.example.com"],
  // Wildcards in different places: the old sample check missed this pair.
  ["api-*.example.com", "*.prod.example.com", "api-x.prod.example.com"],
  [
    "*.s3.*.amazonaws.com",
    "*.s3.eu.amazonaws.com",
    "bucket.s3.eu.amazonaws.com",
  ],
  [
    "*.s3.*.amazonaws.com",
    "bucket.*.eu.amazonaws.com",
    "bucket.s3.eu.amazonaws.com",
  ],
  ["a.*.*.c", "a.b.x.c", "a.b.x.c"],
  ["*", "anything.example.com", "anything.example.com"],
  ["api-*.example.com", "api-.example.com", "api-.example.com"],
  // Legacy rules may carry a port even though the gateway strips it.
  ["api.github.com:443", "api.github.com", "api.github.com"],
  ["*.github.com:8443", "api.github.com", "api.github.com"],
];

const HOST_NON_OVERLAPS: readonly [string, string][] = [
  ["api.github.com", "api.stripe.com"],
  ["github.com", "*.github.com"],
  ["api-*.example.com", "web-*.example.com"],
  ["*.foo.com", "*.bar.com"],
  ["*.s3.*.amazonaws.com", "*.s3.eu.*.amazonaws.com"],
  ["*.s3.*.amazonaws.com", "bucket.s3.eu.west.amazonaws.com"],
  ["a.*.*.c", "a.b.c"],
  ["*-*.example.com", "a-b.example.com"],
  ["api.github.com:443", "api.stripe.com:443"],
];

const PATH_OVERLAPS: readonly [string, string, string][] = [
  ["/v1/users", "/v1/users", "/v1/users"],
  ["/v1/users", "/v1/*", "/v1/users"],
  ["/v1", "/v1/*", "/v1"],
  ["/v1/users", "/v1*", "/v1/users"],
  ["/v1*", "/v1/*", "/v1/users"],
  ["/api/*", "/api", "/api"],
  ["/a/*/b", "/a/x/b", "/a/x/b"],
  ["/v*/users", "/v1/*", "/v1/users"],
  ["*", "/any/path", "/any/path"],
  // Wildcards in different places: the old sample check missed this pair.
  ["/repos/*/issues", "/repos/acme/*", "/repos/acme/issues"],
  ["/repos/acme/*", "/repos/*/issues", "/repos/acme/issues"],
  // A pattern ending in `/` also matches its slashless path at that depth.
  ["/sobjects/*/", "/sobjects/Contact", "/sobjects/Contact"],
  ["/sobjects/*/", "/sobjects/Contact/", "/sobjects/Contact/"],
  ["/a/*/b/*", "/a/x/b/c/d", "/a/x/b/c/d"],
];

const PATH_NON_OVERLAPS: readonly [string, string][] = [
  ["/v1/users", "/v1/users/"],
  ["/v1/users", "/v2/users"],
  ["/repos/acme/*", "/repos/other/*"],
  ["/repos/*/issues", "/repos/*/pulls"],
  ["/sobjects/*/", "/sobjects/Contact/003xx"],
  ["/a/*/b", "/a/x/y/b"],
  ["/api/*", "/apix/y"],
  ["/v*/users", "/x1/*"],
  ["/v1*", "/v2*"],
  ["/a/*/b/*", "/a/x/c/b"],
];

const HOST_CORPUS = [
  "api.github.com",
  "api.stripe.com",
  "github.com",
  "a.b.example.com",
  "api-x.example.com",
  "api-x.prod.example.com",
  "api-.example.com",
  "api-.prod.example.com",
  "bucket.s3.eu.amazonaws.com",
  "bucket.s3.x.amazonaws.com",
  "bucket.s3.eu.west.amazonaws.com",
  "a.b.c",
  "a.b.x.c",
  "x.example.com",
  "prod.example.com",
];

const HOST_PATTERNS = [
  ...HOST_OVERLAPS.flatMap(([a, b]) => [a, b]),
  ...HOST_NON_OVERLAPS.flatMap(([a, b]) => [a, b]),
  "github.com",
  "api-*",
  "*.example.com",
  "*.prod.example.com",
  "bucket.s3.eu.amazonaws.com",
  "a.*.c",
];

const PATH_CORPUS = [
  "/v1/users",
  "/v1",
  "/v1/",
  "/v10/users",
  "/repos/acme/issues",
  "/repos/acme/pulls",
  "/repos/acme/1",
  "/repos/other/issues",
  "/repos/x/issues",
  "/repos/x/pulls",
  "/sobjects/Contact",
  "/sobjects/Contact/003xx",
  "/sobjects/Contact/",
  "/a/x/b",
  "/a/x/b/",
  "/a/x/b/c/d",
  "/a/x/c/b",
  "/a/x/y/b",
  "/api",
  "/api/",
  "/api/x",
  "/apix/y",
  "/any/path",
  "x",
  "/v1/users/extra",
];

const PATH_PATTERNS = [
  ...PATH_OVERLAPS.flatMap(([a, b]) => [a, b]),
  ...PATH_NON_OVERLAPS.flatMap(([a, b]) => [a, b]),
  "/v1/*",
  "/api/*",
  "/a/x/b",
  "/repos/acme/1",
];

describe("hostPatternsIntersect", () => {
  it.each(HOST_OVERLAPS)(
    "finds the overlap of %s and %s on %s",
    (a, b, witness) => {
      expect(hostMatches(witness, a)).toBe(true);
      expect(hostMatches(witness, b)).toBe(true);
      expect(hostPatternsIntersect(a, b)).toBe(true);
      expect(hostPatternsIntersect(b, a)).toBe(true);
    },
  );

  it.each(HOST_NON_OVERLAPS)("finds no overlap between %s and %s", (a, b) => {
    expect(hostPatternsIntersect(a, b)).toBe(false);
    expect(hostPatternsIntersect(b, a)).toBe(false);
  });

  it("agrees with the gateway matcher over a corpus of hosts", () => {
    for (const a of HOST_PATTERNS) {
      for (const b of HOST_PATTERNS) {
        const overlap = hostPatternsIntersect(a, b);
        expect(overlap).toBe(hostPatternsIntersect(b, a));
        if (
          HOST_CORPUS.some(
            (host) => hostMatches(host, a) && hostMatches(host, b),
          )
        ) {
          expect(overlap, `${a} vs ${b}`).toBe(true);
        }
      }
    }
  });
});

describe("pathPatternsIntersect", () => {
  it.each(PATH_OVERLAPS)(
    "finds the overlap of %s and %s on %s",
    (a, b, witness) => {
      expect(pathMatches(witness, a)).toBe(true);
      expect(pathMatches(witness, b)).toBe(true);
      expect(pathPatternsIntersect(a, b)).toBe(true);
      expect(pathPatternsIntersect(b, a)).toBe(true);
    },
  );

  it.each(PATH_NON_OVERLAPS)("finds no overlap between %s and %s", (a, b) => {
    expect(pathPatternsIntersect(a, b)).toBe(false);
    expect(pathPatternsIntersect(b, a)).toBe(false);
  });

  it("treats a missing path pattern as every path", () => {
    expect(pathPatternsIntersect(null, "/v1/*")).toBe(true);
    expect(pathPatternsIntersect("/v1/*", null)).toBe(true);
    expect(pathPatternsIntersect(null, null)).toBe(true);
  });

  it("agrees with the gateway matcher over a corpus of paths", () => {
    for (const a of PATH_PATTERNS) {
      for (const b of PATH_PATTERNS) {
        const overlap = pathPatternsIntersect(a, b);
        expect(overlap).toBe(pathPatternsIntersect(b, a));
        if (
          PATH_CORPUS.some(
            (path) => pathMatches(path, a) && pathMatches(path, b),
          )
        ) {
          expect(overlap, `${a} vs ${b}`).toBe(true);
        }
      }
    }
  });
});
