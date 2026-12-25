import { describe, expect, it } from "vitest";
import {
  foldSearchText,
  levenshteinDistance,
  matchesLearnedSearch,
  searchDistanceBudget,
} from "./learned-path-search";

describe("learned path search", () => {
  it("computes Levenshtein distance", () => {
    expect(levenshteinDistance("github", "github")).toBe(0);
    expect(levenshteinDistance("githb", "github")).toBe(1);
    expect(levenshteinDistance("gihub", "github")).toBe(1);
    expect(levenshteinDistance("stipe", "stripe")).toBe(1);
    expect(levenshteinDistance("", "git")).toBe(3);
  });

  it("uses a length-based edit budget", () => {
    expect(searchDistanceBudget("gi")).toBe(0);
    expect(searchDistanceBudget("git")).toBe(0);
    expect(searchDistanceBudget("githb")).toBe(1);
    expect(searchDistanceBudget("verylongname")).toBe(3);
  });

  it("matches partial contains at any position", () => {
    expect(matchesLearnedSearch("api.github.com", "git")).toBe(true);
    expect(matchesLearnedSearch("api.github.com", "hub")).toBe(true);
    expect(matchesLearnedSearch("GitHub prod", "git")).toBe(true);
    expect(matchesLearnedSearch("Stripe key", "git")).toBe(false);
  });

  it("matches Levenshtein typos and keeps all candidate matches", () => {
    expect(matchesLearnedSearch("api.github.com", "githb")).toBe(true);
    expect(matchesLearnedSearch("api.github.com", "api.githb")).toBe(true);
    expect(matchesLearnedSearch("GitHub prod", "gihub")).toBe(true);
    expect(matchesLearnedSearch("Stripe key", "stipe")).toBe(true);
    expect(matchesLearnedSearch("api.stripe.com", "stripe")).toBe(true);
    expect(matchesLearnedSearch("api.stripe.com", "git")).toBe(false);
    expect(matchesLearnedSearch("GET", "git")).toBe(false);
    expect(matchesLearnedSearch("/repos/*/issues", "repos")).toBe(true);
    expect(matchesLearnedSearch("/repos/*/issues", "issus")).toBe(true);
    expect(matchesLearnedSearch("/repos/*/issues", "pulls")).toBe(false);
  });

  it("folds accents and case so mobile autocorrect variants still match", () => {
    expect(foldSearchText("GîtHub")).toBe("github");
    expect(matchesLearnedSearch("api.github.com", "gît")).toBe(true);
    expect(matchesLearnedSearch("GitHub prod", "gît")).toBe(true);
    expect(matchesLearnedSearch("GitHub prod", "GÎT")).toBe(true);
  });

  it("treats whitespace as empty and punctuation-only queries as literal text", () => {
    expect(matchesLearnedSearch("api.github.com", "   ")).toBe(true);
    expect(matchesLearnedSearch("api.github.com", "-")).toBe(false);
    expect(matchesLearnedSearch("api.github.com", ".")).toBe(true);
    expect(matchesLearnedSearch("api.github.com", "...")).toBe(false);
    expect(matchesLearnedSearch("my-app.example.com", "-")).toBe(true);
  });

  it("requires every word to match something", () => {
    expect(matchesLearnedSearch("api.github.com GitHub", "git hub")).toBe(true);
    expect(matchesLearnedSearch("api.github.com GitHub", "git stripe")).toBe(
      false,
    );
    expect(matchesLearnedSearch("anything", "")).toBe(true);
  });
});
