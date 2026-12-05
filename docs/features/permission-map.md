# Per-item endpoint permissions (the permission map)

**Status (2026-12-05):** proposed. The substrate is built and open for review
in PR #1 ([`endpoint-map.md`](./endpoint-map.md)); the compiler that produces
the map is **not built**. Every decision taken so far is recorded below, with
its status and the reason — this file is the record, not the chat.

---

## 1. The feature we want

An **item** (an API key or OAuth connection in a vault) should be governed at
the level of **its own API's operations**, not at the level of a catalog tool.

Today an item gets one switch per catalog tool — for GitHub, sixteen of them
("List repositories", "Create issue", …) plus one "Other requests" catch-all.
The operator wants to say:

> "The agent may read this repo, may open issues, must ask before merging, and
> must never transfer ownership."

…where each of those is one **endpoint**, and setting "never" on one of them
provably cannot change what happens to any other. That table of endpoints, with
a level each, is the **permission map** (short: the map).

**Levels**, the same three the product already has everywhere else:

| level   | meaning                                    | compiles to                             |
| ------- | ------------------------------------------ | --------------------------------------- |
| allow   | runs unattended                            | `allow`                                 |
| ask     | holds until a human approves               | `allow` + `require_approval`            |
| never   | refused, no hold, no retry                 | `block`                                 |
| inherit | take the parent node's level (the default) | no row of its own — resolved at compile |

Plus one row that is not an endpoint: **"Other requests"** — everything the map
does not name. It is the item's existing catch-all control, renamed and
re-used, never a second field (D13).

### Non-goals (v1)

- Not per-agent, per-request-shape, or per-query-string policy (D4).
- Not a learning system. Nothing infers levels; the operator decides, the
  product then counts what it saw (**evidence, not source**, D14).
- Not an importable/shareable artifact in v1 (D19) and not a cross-deployment
  "what other operators saw" corpus (D6).
- Not a replacement for org rules; an org `never` still wins over the map.

---

## 2. Why the sheet cannot express this today

The substrate is the reason PR #1 exists: a `secret`/`connection` target could
only narrow by `appTools` — a closed vocabulary of catalog tool ids — so
"never on `POST /v1/transfer`" was not expressible at all. Read
[`endpoint-map.md`](./endpoint-map.md) §1–§2 for the full argument. In short:

- a catalog tool's `pathPattern` is often a whole subtree (`/items/*` matches
  `/items/export/run`, and deeper), so several operations share one row;
- endpoints the catalog does not list have no row, so they fall to the
  catch-all and cannot be named;
- the item's rows are rewritten wholesale on every save of the existing sheet,
  so a second, finer-grained source of truth would be destroyed by the first.

---

## 3. The model

**The map is one JSON document on the item.** Policy rows are its _compiled
output_, and the compiler is the only writer of that item's permission rows
(D9). A tree of nodes is not N policy rows edited in place.

A node is a path with a level; segments are either a literal (`repos`), a
parameter (`{owner}`, rendered as a closed class, never a regex — D5), or the
rest (`{path*}` — rejected, unfaithful to compile, D11).

```
/repos/{owner}/{repo}                     allow     (authored)
/repos/{owner}/{repo}/pulls               inherit
/repos/{owner}/{repo}/pulls/{pull_number}/merge   ask   (authored)
/repos/{owner}/{repo}/transfer            never     (authored)
Other requests                            allow
```

`POST /repos/o/r/transfer?X=1` → **never**. `GET /repos/o/r/pulls/7` → **allow**
(reaches `pulls`, inherits). Compilation emits **one row per known operation**,
fully expanded, so inheritance is resolved by a pure, testable function at
compile time and never depended on at request time (D8).

The compiled rows use the primitive from PR #1: `kind:"connection"` (or
`"secret"`), `appTools:[tool]`, `pathPattern`, `method`, and a deterministic
`logicalId = "map:" + itemId + ":" + sha1(canonicalNode)` (D10), upserted so
audit history and rate-limit budgets survive a re-compile.

---

## 4. Decision log

Every entry is a ruling that constrains future work. Status vocabulary:
**implemented** (in the tree), **accepted** (decided, not yet built),
**deferred** (decided to postpone, with the condition), **cut** (decided
against). `B*`/`M*` reference the review findings in §5.

| id  | decision                                                                                                                                                                                                                                                     | status      | why, and what it rules out                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | A node's level applies to everything under it; a child **may** be looser than its parent (nearest ancestor wins).                                                                                                                                            | accepted    | The operator's mental model is a file tree. Rules out "child inherits, period".                                                                                        |
| D2  | The fallback ("Other requests") **never inherits** from a parent node; it is the item's own catch-all.                                                                                                                                                       | accepted    | Otherwise a `never` at the root would silently become the default for unnamed operations.                                                                              |
| D3  | Method gating lives **inside the item's row set** (a destructive-method floor row), not as a global knob.                                                                                                                                                    | accepted    | Keeps the guarantee local to the item; a floor that lives elsewhere could be reordered by an org admin.                                                                |
| D4  | The **query-string axis is cut**. Observed query _keys_ may be shown read-only, outside the node model.                                                                                                                                                      | cut         | The matcher strips the query before matching and before storage, so a query row could never be enforced — the UI would promise what the engine will not keep (M2).     |
| D5  | Parameters are a **closed segment class** (`literal`, `identifier`, `integer`, `uuid`, `opaque`), matched by fixed predicates in both ports. No user regex.                                                                                                  | accepted    | A regex is a second persisted dialect that an older gateway reads as a glob → literal match → fail-open (M3).                                                          |
| D6  | **v1 seeds from the shipped catalog** ("pre-filled from the catalog" = audited, free). Cross-deployment sharing of maps is out of scope.                                                                                                                     | accepted    | There is no telemetry path in the self-hosted product and per-deployment trees do not compound; the durable path is contributing the map to the catalog (M6).          |
| D7  | The artifact is named **"endpoint map"**, never "profile".                                                                                                                                                                                                   | implemented | `profileId` already means the authz _principal_; reusing the noun in payloads that carry both is a silent privilege bug (M4).                                          |
| D8  | **One row per known operation**, resolved at compile time — not one row per node.                                                                                                                                                                            | accepted    | Three of the four inheritance laws are otherwise compiler-only with no runtime backstop; first-match ordering silently disagrees with the picture (B4).                |
| D9  | The map is a **JSON document on the item**; the compiler is its only writer; the existing sheet renders it read-only while a map exists.                                                                                                                     | accepted    | `PUT /v2/items/{id}/permissions` deletes every `source='permission'` row on save, so a second writer would delete the map with no error (B2).                          |
| D10 | Deterministic `logicalId` (`map:<itemId>:<sha1(canonicalNode)>)` and **upsert**, never delete-all-then-insert.                                                                                                                                               | accepted    | `logicalId` keys the audit trail and the rate-limit counter; `randomUUID()` per save orphans both and resets budgets (B3).                                             |
| D11 | Parameter nodes compile to `…/*/` (depth-pinned). Multi-segment parameters (`{path*}`) are **rejected at authoring**, not at eval.                                                                                                                           | accepted    | `/items/*` takes the prefix branch and matches `/items/export/run`; the naive compile turns "one item = ask" into a subtree grant (B5).                                |
| D12 | `MAX_NODES_PER_ITEM = 200`, alert at 150, `422` on exceed, enforced in the compiler.                                                                                                                                                                         | accepted    | A wrong shape heuristic on a nested path yields 10⁴–10⁶ nodes; publish copies the whole draft and connect loads every rule (M7).                                       |
| D13 | **One concept, one name**: "Other requests" aliases the item's existing catch-all (same value, same write). No second field, no extra global switch.                                                                                                         | accepted    | Three controls with one semantic is how a `never` gets silently unset (M8). `ask` is not a legal default rule action, so the tail row is `allow + require_approval`.   |
| D14 | Traffic is **evidence, not source**: hit counts and "seen, unknown" flags only; never invented patterns. Counts come from a small `observed_paths` rollup, never from aggregating `request_logs` in the UI.                                                  | accepted    | `keeps_event` drops the exact band a per-path map governs (`allowed`, not injected, 4xx) — and aggregating `request_logs` is a 10–40 s query at 5M rows/item (M1, M7). |
| D15 | APIs whose **operation lives in the query or body** (GraphQL, `?action=purge`, `alt=media`) are declared **unsupported** by the map and routed to the catalog tools, which already discriminate queries from mutations.                                      | accepted    | A path row would grant the destructive sibling while the tree claims it covered it. Declared limitation beats a lying UI (M2).                                         |
| D16 | **Both ports ship together.** A compiled map is a shared artifact interpreted by two build-frozen binaries; an older gateway ignores the narrowing, which fails **open**.                                                                                    | accepted    | Release-ordering constraint, not a code one. Also gates the pre-flight: zero non-network `path_pattern` rows exist today.                                              |
| D17 | An approval is bound to `(logicalId, generation)`; approving **re-evaluates** and refuses with `approval_superseded` if the verdict changed.                                                                                                                 | accepted    | A hold waits 180 s, rules are cached ~60 s, and `Approved` forwards with no re-evaluation — tightening to `never` during a hold still executes (B6).                   |
| D18 | Every decision records `extra_data.policy_verdict` (`rule_logical_id`, `generation`, `node_id`, `node_pattern`, `level_source: self\|inherited`, `inherited_from_node_id`, `map_id`, `evaluator`).                                                           | accepted    | `jsonb` column already exists — no migration; without it an inherited verdict is unreconstructible after one edit (M10).                                               |
| D19 | Export/import is **v2**, and the artifact must be self-describing (`schemaVersion`, `generator`, `spec{…}`, `catalogDigest`, `provenance`), compiled and **dry-run on import**, refusing unknown tool ids / hosts / versions rather than partially applying. | deferred    | An artifact outlives its API; unknown tool ids make `allow` match nothing and fall to the terminal — a fail-silent loosening (M5).                                     |
| D20 | The feature is **not** called "learning mode"; the product does not adapt, the operator decides.                                                                                                                                                             | accepted    | Naming it "learning" promises inference that D6 and D14 both refuse (M9).                                                                                              |

---

## 5. Review findings and where they landed

The concept was reviewed by seven lenses (codebase details, implementation
readiness, design, structural, zoom-out, comprehension, plus a red-team pass).
The summary a reader needs:

| finding | in one line                                                                                          | resolution                                                                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1      | No item-bound path target exists — the tree's central primitive is missing                           | **PR #1**: `pathPattern`/`method` on `secret`/`connection`; no migration needed. Done.                                                            |
| B2      | The tree would be a third source of truth, and the second one is rewritten wholesale on save         | D9 (JSON document + compiler as only writer)                                                                                                      |
| B3      | Every save mints `randomUUID()`, so the audit key and the rate-limit counter die on save             | D10 (deterministic `logicalId`, upsert)                                                                                                           |
| B4      | Three of four inheritance laws are compiler-only, with no runtime backstop                           | D8 (resolve at compile time, one row per operation)                                                                                               |
| B5      | `{id}` has no faithful compile target; naive emission is a whole-subtree grant                       | D11 (`…/*/`, depth-pinned)                                                                                                                        |
| B6      | An approved hold executes against a rule set that may no longer say `allow`                          | D17 (bind to `(logicalId, generation)`, re-evaluate on approve)                                                                                   |
| B7      | No property test pins compiled patterns against over-matching or wrong ancestor order                | **slice 3** — the gating test; nothing ships without it                                                                                           |
| M1      | The traffic seed cannot see the band the map governs (`keeps_event` never tests `status`)            | D14; widening `keeps_event` deliberately not in v1                                                                                                |
| M2      | Query parameters must be cut, not "shown but undecided"                                              | D4 + D15                                                                                                                                          |
| M3      | Per-segment regex is a new persisted dialect that fails open on older gateways                       | D5 (closed enum)                                                                                                                                  |
| M4      | "Profile" is a taken word and it decides authorization scope                                         | D7 ("endpoint map")                                                                                                                               |
| M5      | A shared artifact outlives its API and degrades silently                                             | D19 (deferred to v2 with a strict import contract)                                                                                                |
| M6      | The catalog is already the tree, and it is the artifact that compounds                               | D6 (seed from catalog; contribute back, don't share between deployments)                                                                          |
| M7      | Scale: publish copies the whole draft, connect loads every rule, `request_logs` is unbounded         | D12 (cap) + D14 (`observed_paths`) + retention named as a separate project                                                                        |
| M8      | The fallback posture is a third name for a knob that already ships, and `ask` is not a legal default | D13                                                                                                                                               |
| M9      | The recurring affordance is missing: "turn this request into a rule", "Always allow this endpoint"   | **slice 7** (approval side) and a later activity-side affordance                                                                                  |
| M10     | Nothing records who decided, and nothing reports that evidence was lost                              | D18 (+ drop counters on the heartbeat, owned by the logging project)                                                                              |
| M11     | The tree's semantics are not visible on screen, and its counts have three incompatible meanings      | **slice 5**: authored vs effective rendered by the compiler's own ordering; counts always `9 in spec · 7 seen · 0 routes`; `0` rendered as a lint |

Nits from the review (dead-rule lints, `!` badges on looseness, open rows
filtered to traffic-touched + write methods) are UI detail for slice 5.

---

## 6. Slices

The UI is the cheap part; the substrate is not. Ordered by dependency.

| #   | slice                                                                                                                                                 | depends | status           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------------- |
| 0   | **The representation** (B1) — target carries one operation, both ports, corpus, pre-flight SQL proving zero non-network `path_pattern` rows           | —       | **done (PR #1)** |
| 1   | **Map document + deterministic `logicalId`**, upsert not delete-all; sheet read-only while a map exists                                               | 0       | next             |
| 2   | **Compiler laws**: expansion to one row per known operation, `…/*/`, `MAX_NODES_PER_ITEM = 200`, the method floor, one tail "Other requests" row      | 0       | —                |
| 3   | **The gating property tests**: compiled set equals the compiler's own ancestor resolution; a sibling's request never matches this node; corpus parity | 2       | —                |
| 4   | **Seeds**: one catalog provider + OpenAPI paste (literals only, parameters marked, closed classes)                                                    | 2       | —                |
| 5   | **Preview** through `policy-simulate` + an "effective" column generated by the compiler                                                               | 2       | —                |
| 6   | **`extra_data.policy_verdict`** (D18) + two expression indexes                                                                                        | 0, 1    | —                |
| 7   | **Approval binding** (D17): node + generation on the card, re-evaluate on approve, "Always allow this endpoint" writes the node                       | 6       | —                |
| 8   | **`observed_paths`** rollup + item-scoped read API (parallel; needed before any count is shown)                                                       | —       | —                |

Deliberately cut from v1: query axis (D4) · regex (D5) · traffic shape
induction (D14) · export/import (D19) · "system-known map" (D6) · `keeps_event`
widening (M1) · `request_logs` partitioning and retention (a separate project).

**The one slice that is not negotiable:** 3. A compiler that emits globs which
over-match converts a sibling's `never` into an inherited `allow`, and no
amount of UI honesty survives that.

---

## 7. Open questions

1. **LLM hosts.** Does the map cover them? The deny-default carve-out does not
   apply there today, and D13's tail row would be a plain rule. Needs a ruling
   before slice 2 ships.
2. **Who authors a map** — any vault member, or only the vault owner? The rows
   land as `scope:'workspace'` with the vault's access identity; the two are
   not the same population.
3. **Map vs. sheet conflict.** D9 says read-only. Does the sheet then _refuse_
   the write, or offer "convert this map back into tools"? Refusing is honest;
   converting is lossy in the direction the operator can see.
4. **`generation` retention.** Published generations are pruned to 10 — is
   D18's provenance good enough if the generation it names is gone? (Probably:
   the logical id and pattern survive.)

---

## 8. Where this lives in the tree

| area                                       | file                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| The primitive (built)                      | `apps/gateway/crates/policy-engine/src/{types,assemble,evaluate}.rs`               |
| Its mirror (built)                         | `packages/api/src/services/policy-translation/{types,evaluator,endpoint-match}.ts` |
| The shared corpus both ports are pinned to | `packages/api/src/services/policy-translation/corpus/policy-cases.json`            |
| The writer the compiler must replace       | `packages/api/src/services/permission-service.ts` (`writeItemPermissionsInTx`)     |
| The catalog the map is seeded from         | `apps/gateway/crates/policy-engine/src/catalog.generated.json`                     |
| The sim/preview the map must go through    | `packages/api/src/services/policy-simulate/`                                       |
| Runtime evaluation (first match wins)      | `apps/gateway/crates/policy-engine/src/evaluate.rs`                                |
