# The endpoint map

**Status (2026-12-05):** slice 1 is implemented, tested and committed on
`feat/endpoint-map` (`bcf4c40`). Slice 2 — the compiler that turns an item's
permission tree into those rows — is **not built**. The design it serves comes
from the learning-mode review pass (`concepts_brief.md`, rulings D1–D6 below).

The endpoint map is what lets a policy target name **one operation** instead of
a whole host or app: a path pattern and, optionally, a method. One row per
operation means setting a level on `POST /v1/transfer` cannot change what
`GET /v1/balance` does — the difference between a per-endpoint permission tree
and a per-key switch.

---

## 1. Why the target had to change

An item's permissions are already rows. `writeItemPermissionsInTx`
(`packages/api/src/services/permission-service.ts`) writes, for one item on one
vault:

| row                  | target                                   | meaning                                    |
| -------------------- | ---------------------------------------- | ------------------------------------------ |
| one per catalog tool | `kind: "connection"`, `appTools: [tool]` | this operation, via the provider's catalog |
| one, `tools: []`     | `kind: "connection"` / `kind: "secret"`  | the item's own switch (the catch-all)      |

Every row is `source: "permission"`, `scope: "workspace"` (the vault), carries
one identity on the vault's access record, and encodes its level in two columns:
`allow` → allow, `ask` → allow + `require_approval`, `never` → block.

So the granularity was a **tool**, and a tool is whatever the shipped catalog
says it is: `AppTool.pathPattern` is often a whole subtree (`/items/*` matches
`/items/export/run`, and deeper), several operations can share one pattern, and
endpoints the catalog does not list have no row of their own at all. There was
therefore no way to store "never for this endpoint, allow for the sibling" —
the tree's central primitive did not exist. The review filed that as blocker
**B1**: `pathPattern` was read _only_ by `kind: "network"`
(`assemble.rs::decode_targets`), the zod schema did not allow the field on the
`secret`/`connection` variants, and it was stripped before storage.

Slice 1 removes exactly that blocker.

## 2. The model

```rust
// crates/policy-engine/src/types.rs
Connection { id, provider, tools, methods: MethodFilter, path_pattern: Option<String> }
Secret     { id, host_patterns, path_pattern: Option<String>, method: Option<String> }
```

```ts
// packages/api/src/services/policy-translation/types.ts
{ kind: "connection", connectionId, tools, pathPattern?: string|null, method?: string|null }
{ kind: "secret",     secretId|secretScope,     pathPattern?: string|null, method?: string|null }
```

`kind: "network"` already carried both fields; `app` targets do not gain them
(their granularity is `tools`, which the catalog resolves).

### The four laws

| law                                            | statement                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L1 — absent means whole**                    | neither field set → `true`, the pre-map behaviour. Every row written before the map gates its whole host/app.                                                                                                                                                                                             |
| **L2 — present means one operation**           | either field set → the request must match the **same matcher a `network` target uses**: `matches_request` (Rust) / `endpointMatches` (TS) — path globs (`/items/*` is prefix-and-deeper, `/items/*/` is depth-pinned), the `/info/refs?service=` git-discovery bridge, the method test, and `conditions`. |
| **L3 — narrowing only removes**                | a narrowed row can decide its own operation and nothing else. It cannot hold a sibling's request, and cannot reach a path it does not name. This is the property the review demanded (`B7`); it is what makes a compiled map safe to write without a global analysis.                                     |
| **L4 — a connection row still needs its tool** | on a `connection` target the path narrowing is **ANDed** with the catalog tool match (`app_target_matches`). A row naming `tools: ["x"]` + `pathPattern: "/p"` decides only where both hold. The item's switch row (`tools: []`) uses `methods.allows` instead.                                           |

### One matcher, not two

Both ports call the existing `network` matcher through a two-line adapter, so
path globs, method tests and the git-discovery bridge cannot drift between
network targets and mapped rows:

- Rust — `evaluate.rs::narrows_to()` builds a throwaway `PolicyRule` with
  `pseudo_rule(...)` (path defaults to `"*"`, the rule's own `conditions`, and
  the rule's truncation polarity) and calls `matches_request`.
- TypeScript — `policy-translation/evaluator.ts::narrowedTo()` calls
  `endpointMatches(request, { pathPattern: pathPattern ?? "*", method, conditions })`.

Call sites: the `Connection` arm (after the `methods.allows` test, before
`app_target_matches`) and the `Secret` arm (after the item-permission `carried`
test, before `host_matches`). Order is deliberate — a block row must still be
bound to the connection/secret that actually governs the request before its
path is consulted.

### Storage, validation, round-trip

- `policy_rule_targets` **already** had `path_pattern` and `method` columns; no
  migration. `policy_rule_targets_kind_shape` does not constrain either.
- `validations/policy.ts`: both fields optional on `secret`, `network` (already)
  and now `connection`; `pathPattern` is `z.string().max(1000)`, `method` is the
  five-verb enum `GET|POST|PUT|PATCH|DELETE`.
- `policy-service.ts`: `PolicyTargetDto` returns `pathPattern`/`method` (as
  `string | null`) on connection and secret targets; `toTargetDto` reads
  `row.pathPattern`/`row.method`; `targetCreate` writes
  `pathPattern: t.pathPattern ?? null`, `method: t.method ?? null`.
- `policy-simulate/sim-rule.ts` spreads both fields into the simulated rule, so
  the preview screen and the gateway agree.
- Backwards compatible by construction: `#[serde(default)]` on the corpus
  fixtures' new fields, and `null`/`None` reproduces the old behaviour exactly.

## 3. What slice 1 changed

| file                                                                          | change                                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `crates/policy-engine/src/types.rs`                                           | `Target::Connection.path_pattern`, `Target::Secret.path_pattern/.method`                   |
| `crates/policy-engine/src/assemble.rs`                                        | both arms carry the row's fields through                                                   |
| `crates/policy-engine/src/evaluate.rs`                                        | `narrows_to()` + `pseudo_rule()`; wired into both arms; `mod endpoint_map_tests` (5 tests) |
| `crates/policy-engine/src/corpus_test.rs`                                     | corpus targets carry the fields; case count 67 → 71                                        |
| `packages/api/src/services/policy-translation/types.ts`                       | `NewTarget` connection/secret fields                                                       |
| `packages/api/src/services/policy-translation/evaluator.ts`                   | `narrowedTo()` + both call sites                                                           |
| `packages/api/src/services/policy-translation/corpus/policy-cases.json`       | 4 new shared cases                                                                         |
| `packages/api/src/services/policy-translation/evaluator-endpoint-map.test.ts` | 5 mirror tests                                                                             |
| `packages/api/src/services/policy-simulate/sim-rule.ts`                       | loader spreads the fields                                                                  |
| `packages/api/src/validations/policy.ts`                                      | schema accepts them                                                                        |
| `packages/api/src/services/policy-service.ts`                                 | DTO + create/update write path                                                             |

Verification at `bcf4c40`: `cargo test -p policy-engine` **154 passed**,
`cargo fmt --check` and clippy clean; `packages/api` vitest **4076 passed /
1054 skipped**; `pnpm check-types` clean (api, db, ui, web); prettier clean.

The five Rust tests are the specification, and the TS file mirrors them:

1. a narrowed block hits its operation and leaves the rest of its host,
2. a path alone narrows every method on it,
3. a narrowed _ask_ (`require_approval`) holds only its operation,
4. a row with neither field still gates the whole host,
5. a connection row narrows by path on the provider's catalog host, bound to
   the connection that won injection.

The four corpus cases (`policy-cases.json`, both ports read the same file) are:
a mapped key blocks its operation only; leaves another operation of the same
host; a mapped connection blocks its path only; leaves the rest of the app.

## 4. Slice 2 — the compiler (designed, not built)

The compiler turns an item's permission tree into rows. It is a _writer_
change: `writeItemPermissionsInTx` (or a sibling `compileItemMap`) emits one row
per known operation instead of one row per tool.

**Input.** `crates/policy-engine/src/catalog.generated.json` — 76 providers,
each `{ tool: { hosts: [...], paths: [...], methods: [...] } }` (GitHub has 16
tools; `list_repos` = `api.github.com` + `/user/repos` + `GET`). Plus, for
endpoints the catalog does not know, the item's own map (an OpenAPI paste,
literals only).

**Rules.**

- one row per known operation: `tools: [<tool>]`, `pathPattern: <path>`,
  `method: <verb>` — and, when the operation is _outside_ the catalog,
  `tools: []` with the same narrowing.
- deterministic identity: `logicalId = map:<itemId>:<sha1(canonicalNode)>`, and
  the write is an **upsert**, not delete-all. Today every save mints a fresh
  `randomUUID()` (review blocker B3), which resets the audit key and the
  rate-limit counter on the first save.
- `MAX_NODES_PER_ITEM = 200` (alert at 150), enforced with a 422 — never by
  silently truncating.
- **the method floor lives inside the item's own row set**: destructive methods
  (`DELETE`, and the same class) start at _hold for approval_, written as a row
  in the map. Because the engine is pure first-match within a strictness band,
  an explicit node row placed above the floor overrides it, and an org rule
  remains a separate, stricter-wins ceiling that no item row can cross.
- **one tail catch-all**, named "Other requests", aliased to the existing item
  switch (`tools: []`, no path). Not a second control, not a third name.
- expansion order carries the inheritance laws the runtime does _not_ enforce:
  nearest-ancestor-wins, parent-as-default and literal-beats-parameter are
  compiler ordering invariants only. Parameter nodes compile to `…/*/`
  (depth-pinned), never to `…/*` (which is a subtree grant).

**Tests that gate it** (review B7): (a) no generated pattern matches a sibling
node — i.e. L3 holds over the whole compilation, case by case; (b) the
nearest-ancestor property over the compiled order. Both belong in the shared
corpus so the two ports assert the same thing.

**Not in the compiler.** It must never aggregate `request_logs` from the
authoring UI (unbounded, and the wrong evidence class); traffic counts need a
separate `observed_paths(item_id, method, host, path, hits, first_seen,
last_seen)` rollup written from the existing flush.

## 5. Deferred, and why

| item                             | ruling                                                                                                                                                                                                           |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| query parameters                 | **undecided, deferred** (D4). `hooks.rs` strips the query before the row, so a query axis would be a new evidence source, not a new column.                                                                      |
| per-segment user patterns        | closed enum only (`literal \| identifier \| integer \| uuid \| opaque`), matched by fixed predicates in both ports. No stored regex dialect: an older gateway would fail open on it (D5).                        |
| export / import of a learned map | extract and re-apply elsewhere, **not** in v1. "Pre-filled from the shipped catalog" _is_ v1; "pre-filled from what other deployments saw" needs a central registry this product has no telemetry path for (D6). |
| "system-known profile"           | cut — `profile` is a taken word (`AccessProfile`, `AgentProfile`, `PolicyRuleIdentity.profileId`).                                                                                                               |
| widening `keeps_event`           | cut. It currently drops allowed un-injected non-LLM rows **and 401s** — the class the tree most needs — but that is its own change.                                                                              |
| approval binding                 | open: bind the card to `(logicalId, generation)`, re-evaluate on approve, emit `approval_superseded` (B6).                                                                                                       |
| verdict provenance               | open: `extra_data.policy_verdict` (generation + node + ancestor + map) + two expression indexes.                                                                                                                 |
| ownership                        | **vault-level only** (D3). Neither `Secret` nor `AppConnection` has a creator column; whoever can write the vault owns the item and is the actor allowed to lift the in-map floor.                               |
| new endpoints                    | **fall to the fallback, never to an ancestor's level** (D1). The map covers known operations; nothing inherits.                                                                                                  |

Both ports must ship together: a compiled map is a shared artifact interpreted
by two build-frozen binaries, and the older one would ignore the narrowing —
which fails _open_ (it decides the whole host). That is a release-ordering
constraint, not a code one.

## 6. Where this runs (sandbox)

A live stack of this branch is up on this machine, isolated from the production
OneCLI (10254/10255/10256, Postgres 5432):

|          | URL                           | note                                                           |
| -------- | ----------------------------- | -------------------------------------------------------------- |
| UI       | **http://192.168.4.38:18080** | `next dev`, LAN-visible; the browser only ever needs this port |
| api      | 127.0.0.1:18156               | `tsx watch`, also `0.0.0.0`                                    |
| gateway  | 127.0.0.1:18155               | `onecli-gateway --port 18155`                                  |
| Postgres | 127.0.0.1:15432               | rootless podman, container `onecli-sandbox-pg`                 |

Sign in as `sandbox@onecli.local` / `sandbox-sandbox-1` (first user, owns the
org). Scripts and operational notes live in `/var/lib/aoe/onecli-sandbox/`:
`start.sh`, `stop.sh`, `status.sh`, `build-gateway.sh`, `README.md`.

Workarounds, all kept **outside** the branch (the checkout stays clean at
`bcf4c40`): Postgres runs under rootless podman because the Docker socket is
root-only; `patches/vendored-openssl.patch` is applied and reverted around
gateway builds because the host has no `libssl-dev`/`pkg-config`; `libclang`
comes from a pip install into `py/` for `pg_query`/bindgen; `bin/pnpm` is a
`corepack` shim; the Next dev server is started with `env -u AI_AGENT` because
Next 16.4 detects an agent session and _stops_ to print an upgrade advisory
(unrelated to this branch — the fork stays pinned at `16.4.3`).

Verified live: session sign-up/login, `/v1/*` and `/gw/*` through the Next dev
proxy, `/v1/org/policy/rules` GET/POST/DELETE, and this branch's own field
round-trip —

```http
POST /v1/org/policy/rules
{"name":"probe","action":"block","targets":[{"kind":"network","hostPattern":"api.example.com","pathPattern":"/v1/foo","method":"GET"}]}
```

→ stored and returned `pathPattern`/`method` intact; `DELETE` → 204.

`GATEWAY_ALLOW_PRIVATE_DESTINATIONS` is unset there, so the gateway refuses
private/loopback egress; set it to point the gateway at a local mock service.
