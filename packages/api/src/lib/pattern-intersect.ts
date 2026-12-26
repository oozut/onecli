import { asciiLower, stripHostPort } from "./path-match";

/**
 * Whether two host/path patterns can both match the same request host/path.
 * Used by the service rule list (does a rule's target decide this service's
 * requests?) and by the service rule-book import (does a target belong to this
 * service?).
 *
 * The old check sampled each pattern once by replacing `*` with `x`; that
 * misses overlaps when the wildcards sit in different places (a rule over
 * `/repos/*` middle segments and a key narrowed to `/repos/acme/*` both match
 * `/repos/acme/issues`). Here each pattern is compiled to a small NFA that
 * mirrors the gateway's matcher (`hostMatches` / `pathMatches`), and the two
 * automata are intersected by walking pairs of states whose edges can consume
 * the same character.
 */

type Pred =
  | { kind: "literal"; ch: string }
  | { kind: "any" }
  | { kind: "notDot" }
  | { kind: "notSlash" };

interface Transition {
  to: number;
  pred: Pred;
}

interface Nfa {
  accept: ReadonlySet<number>;
  starts: readonly number[];
  transitions: readonly (readonly Transition[])[];
}

const EMPTY_NFA: Nfa = {
  accept: new Set(),
  starts: [0],
  transitions: [[]],
};

class NfaBuilder {
  readonly transitions: Transition[][] = [];
  readonly accept = new Set<number>();

  newState(): number {
    this.transitions.push([]);
    return this.transitions.length - 1;
  }

  add(from: number, pred: Pred, to: number): void {
    this.transitions[from]?.push({ pred, to });
  }

  /** Adds a literal-character chain from `from` and returns its end state. */
  literal(from: number, text: string): number {
    let cur = from;
    for (const ch of text) {
      const next = this.newState();
      this.add(cur, { kind: "literal", ch }, next);
      cur = next;
    }
    return cur;
  }

  build(start: number): Nfa {
    return {
      accept: this.accept,
      starts: [start],
      transitions: this.transitions,
    };
  }
}

const unionNfas = (nfas: readonly Nfa[]): Nfa => {
  const nonEmpty = nfas.filter((nfa) => nfa.starts.length > 0);
  if (nonEmpty.length === 0) return EMPTY_NFA;
  if (nonEmpty.length === 1) return nonEmpty[0] ?? EMPTY_NFA;

  const transitions: Transition[][] = [];
  const accept = new Set<number>();
  const starts: number[] = [];
  let offset = 0;
  for (const nfa of nonEmpty) {
    for (const outgoing of nfa.transitions) {
      transitions.push(
        outgoing.map((transition) => ({
          pred: transition.pred,
          to: transition.to + offset,
        })),
      );
    }
    for (const start of nfa.starts) starts.push(start + offset);
    for (const state of nfa.accept) accept.add(state + offset);
    offset += nfa.transitions.length;
  }
  return { accept, starts, transitions };
};

const matchesLiteral = (ch: string, pred: Pred): boolean => {
  switch (pred.kind) {
    case "literal":
      return pred.ch === ch;
    case "any":
      return true;
    case "notDot":
      return ch !== ".";
    case "notSlash":
      return ch !== "/";
  }
};

/** Whether the two predicates accept at least one common character. */
const predicatesIntersect = (a: Pred, b: Pred): boolean => {
  if (a.kind === "literal") return matchesLiteral(a.ch, b);
  if (b.kind === "literal") return matchesLiteral(b.ch, a);
  // Every non-literal predicate accepts an ordinary character (not `.` or `/`).
  return true;
};

/**
 * Whether the two NFAs accept a common, non-empty string. A product walk over
 * state pairs: two edges can be taken together when their predicates can read
 * the same character.
 */
const nfaIntersects = (a: Nfa, b: Nfa): boolean => {
  if (a.starts.length === 0 || b.starts.length === 0) return false;
  const bStates = b.transitions.length;
  const seen = new Set<number>();
  const queue: { consumed: boolean; sa: number; sb: number }[] = [];
  const enqueue = (sa: number, sb: number, consumed: boolean): void => {
    const key = ((sa * bStates + sb) * 2 + (consumed ? 1 : 0)) | 0;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push({ consumed, sa, sb });
  };
  for (const sa of a.starts) {
    for (const sb of b.starts) enqueue(sa, sb, false);
  }
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current === undefined) break;
    const { consumed, sa, sb } = current;
    if (consumed && a.accept.has(sa) && b.accept.has(sb)) return true;
    const aEdges = a.transitions[sa] ?? [];
    const bEdges = b.transitions[sb] ?? [];
    for (const aEdge of aEdges) {
      for (const bEdge of bEdges) {
        if (predicatesIntersect(aEdge.pred, bEdge.pred)) {
          enqueue(aEdge.to, bEdge.to, true);
        }
      }
    }
  }
  return false;
};

const countStars = (value: string): number => {
  let count = 0;
  for (const ch of value) if (ch === "*") count += 1;
  return count;
};

/**
 * Host patterns, mirroring `hostMatches`:
 * - no `*`: an exact host;
 * - one `*`: prefix + any characters (including dots) + suffix, with the
 *   prefix/suffix occupying disjoint positions (`length >= prefix + suffix`);
 * - two or more `*`: label-bounded segments, one host label per pattern label,
 *   where a label wildcard consumes at least one non-dot character.
 */
const buildHostNfa = (pattern: string): Nfa => {
  const normalized = asciiLower(stripHostPort(pattern));
  const stars = countStars(normalized);
  const builder = new NfaBuilder();
  const start = builder.newState();

  if (stars === 0) {
    const end = builder.literal(start, normalized);
    builder.accept.add(end);
    return builder.build(start);
  }

  if (stars === 1) {
    const star = normalized.indexOf("*");
    const prefix = normalized.slice(0, star);
    const suffix = normalized.slice(star + 1);
    const loop = builder.literal(start, prefix);
    builder.add(loop, { kind: "any" }, loop);
    const end = builder.literal(loop, suffix);
    builder.accept.add(end);
    return builder.build(start);
  }

  const labels = normalized.split(".");
  let cur = start;
  for (const [index, label] of labels.entries()) {
    if (index > 0) {
      const next = builder.newState();
      builder.add(cur, { kind: "literal", ch: "." }, next);
      cur = next;
    }
    if (label === "") return EMPTY_NFA;
    const star = label.indexOf("*");
    if (star === -1) {
      cur = builder.literal(cur, label);
      continue;
    }
    const prefix = label.slice(0, star);
    const suffix = label.slice(star + 1);
    // A second `*` in one label makes labelMatches refuse every host.
    if (suffix.includes("*")) return EMPTY_NFA;
    cur = builder.literal(cur, prefix);
    const afterOne = builder.newState();
    builder.add(cur, { kind: "notDot" }, afterOne);
    builder.add(afterOne, { kind: "notDot" }, afterOne);
    cur = builder.literal(afterOne, suffix);
  }
  builder.accept.add(cur);
  return builder.build(start);
};

/**
 * Whether two host patterns can match the same host.
 */
export const hostPatternsIntersect = (a: string, b: string): boolean =>
  nfaIntersects(buildHostNfa(a), buildHostNfa(b));

// ── Path patterns (mirroring `pathMatches`) ─────────────────────────────────

const hasMidPathWildcard = (pattern: string): boolean =>
  pattern.length > 1 && pattern.slice(0, -1).includes("*");

/**
 * One path segment against `segmentMatches`: `*` matches any run of non-slash
 * characters (zero or more), so prefix/suffix are separated by an arbitrary
 * middle and consume disjoint positions (`length >= prefix + suffix`).
 */
const addSegment = (
  builder: NfaBuilder,
  from: number,
  pattern: string,
  requireNonEmpty: boolean,
): number | null => {
  const star = pattern.indexOf("*");
  if (star === -1) {
    if (pattern === "") return requireNonEmpty ? null : from;
    return builder.literal(from, pattern);
  }
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  let cur = builder.literal(from, prefix);
  if (requireNonEmpty && prefix.length === 0 && suffix.length === 0) {
    // The bare "*" segment also matches an empty segment; this branch needs
    // at least one character.
    const one = builder.newState();
    builder.add(cur, { kind: "notSlash" }, one);
    builder.add(one, { kind: "notSlash" }, one);
    cur = one;
  } else {
    builder.add(cur, { kind: "notSlash" }, cur);
  }
  // A second `*` is a literal character in `endsWith(suffix)`.
  return builder.literal(cur, suffix);
};

/** Segments of a path joined by "/" (the pattern's degree of slashes). */
const joinSegments = (
  builder: NfaBuilder,
  from: number,
  segments: readonly string[],
  lastNonEmpty: boolean,
): number | null => {
  let cur = from;
  for (const [index, segment] of segments.entries()) {
    if (index > 0) cur = builder.literal(cur, "/");
    const end = addSegment(
      builder,
      cur,
      segment,
      lastNonEmpty && index === segments.length - 1,
    );
    if (end === null) return null;
    cur = end;
  }
  return cur;
};

/**
 * Path patterns, mirroring the five branches of `pathMatches`: `*`; segment
 * wildcards (with a trailing standalone `*` matching 1+ segments and a pattern
 * ending `/` also matching the slashless path at the same depth); `/p/*`
 * (prefix plus slash boundary, also the bare prefix); `/p*`; exact.
 */
const buildPathNfa = (pattern: string): Nfa => {
  if (pattern === "*") {
    const builder = new NfaBuilder();
    const start = builder.newState();
    builder.add(start, { kind: "any" }, start);
    builder.accept.add(start);
    return builder.build(start);
  }

  if (hasMidPathWildcard(pattern)) {
    const segments = pattern.split("/");
    const last = segments[segments.length - 1] ?? "";
    const trailingWild = last === "*";
    if (trailingWild) {
      const fixed = segments.slice(0, -1);
      const builder = new NfaBuilder();
      const start = builder.newState();
      const end = joinSegments(builder, start, fixed, false);
      if (end === null) return EMPTY_NFA;
      const after = builder.literal(end, "/");
      builder.add(after, { kind: "any" }, after);
      builder.accept.add(after);
      return builder.build(start);
    }

    const coreEndsEmpty = segments.length > 1 && last === "";
    if (coreEndsEmpty) {
      const core = segments.slice(0, -1);
      const branches: Nfa[] = [];
      // The pattern's own trailing slash.
      const withSlash = new NfaBuilder();
      const startWithSlash = withSlash.newState();
      const endWithSlash = joinSegments(withSlash, startWithSlash, core, false);
      if (endWithSlash !== null) {
        const after = withSlash.literal(endWithSlash, "/");
        withSlash.accept.add(after);
        branches.push(withSlash.build(startWithSlash));
      }
      // The slashless form `segment_wildcard_matches` also accepts, at the
      // same depth: only when its last segment is non-empty.
      const withoutSlash = new NfaBuilder();
      const startWithoutSlash = withoutSlash.newState();
      const endWithoutSlash = joinSegments(
        withoutSlash,
        startWithoutSlash,
        core,
        true,
      );
      if (endWithoutSlash !== null) {
        withoutSlash.accept.add(endWithoutSlash);
        branches.push(withoutSlash.build(startWithoutSlash));
      }
      return unionNfas(branches);
    }

    const builder = new NfaBuilder();
    const start = builder.newState();
    const end = joinSegments(builder, start, segments, false);
    if (end === null) return EMPTY_NFA;
    builder.accept.add(end);
    return builder.build(start);
  }

  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -2);
    const builder = new NfaBuilder();
    const start = builder.newState();
    const afterPrefix = builder.literal(start, prefix);
    builder.accept.add(afterPrefix);
    const afterSlash = builder.literal(afterPrefix, "/");
    builder.add(afterSlash, { kind: "any" }, afterSlash);
    builder.accept.add(afterSlash);
    return builder.build(start);
  }

  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    const builder = new NfaBuilder();
    const start = builder.newState();
    const end = builder.literal(start, prefix);
    builder.add(end, { kind: "any" }, end);
    builder.accept.add(end);
    return builder.build(start);
  }

  const builder = new NfaBuilder();
  const start = builder.newState();
  const end = builder.literal(start, pattern);
  builder.accept.add(end);
  return builder.build(start);
};

/**
 * Whether two path patterns can match the same request path. An absent
 * pattern (`null`) is every path, so it meets anything; a concrete pattern
 * meets an absent one too.
 */
export const pathPatternsIntersect = (
  a: string | null,
  b: string | null,
): boolean => {
  if (a === null || b === null) return true;
  return nfaIntersects(buildPathNfa(a), buildPathNfa(b));
};
