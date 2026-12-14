# Learning

OneCLI already writes down every request an agent makes in the gateway's
request log — the rows the **Activity** screen draws. Learning reads that
log and answers a narrower question: **which paths do the agents actually
use, and which of them does no rule decide yet?**

The answer is a list of _learned paths_ on **Settings → Organization →
Rules**. Each one can be accepted in a click, which writes an ordinary
organization rule. Nothing else changes: a suggestion only becomes what the
gateway enforces when a rule is written for it.

## What it reads

| What                                     | Where it comes from                                   |
| ---------------------------------------- | ----------------------------------------------------- |
| Method, host, path, outcome, time, vault | `request_logs` — the Activity rows                    |
| The rules enforced right now             | The gateway's own rule load (enabled, published)      |
| The match itself                         | `pathMatches` / `hostMatches`, the gateway's matchers |

It never reads a header, a body or a credential. Those are not in the log
either. Learning adds no collection of its own and no gateway code: it is a
read of what was already kept.

The read is fenced by the same check as the Activity screen: an admin learns
from the vaults they can read, and from nothing else. The span is 30 days by
default and 90 at most, over the newest 20,000 rows — enough to describe
current usage without an unbounded query.

## How a pattern is formed

A month of requests to `GET /repos/acme/issues/1`, `/repos/acme/issues/2`, …
is one learned path, not one per issue. Each path segment that is an id is
replaced with `*`:

- all digits — `12345`;
- a UUID, a commit hash or another long hex blob;
- a date — `2026-01-01`;
- a long opaque token — 16 characters or more with both letters and digits.

Everything else stays literal. `v1`, `repos`, `issues`, `acme` are words,
not ids, and a rule for them should say so.

A volatile **last** segment keeps its depth by ending the pattern in a
slash: `/repos/acme/issues/1` becomes `/repos/acme/issues/*/`. A bare
trailing `*` would match deeper paths as well; the slash is what pins it.
This is the same `*` language the Rules screen takes, and the same matcher
the gateway enforces.

Paths that form no pattern — a host root, or only wildcards — are not
learned: that is a whole host, not a path.

## Governed, or a suggestion

A learned path is **governed** when one enforced rule decides _every_ path
the pattern was built from: its host pattern matches the host, its method
(when it names one) matches every method seen, and its path pattern matches
every sampled path. A rule that covers only part of the pattern does not
hide the rest.

Only ungoverned paths are offered as suggestions, ungoverned first and
busiest first.

## What accepting proposes

Every learned path proposes **Ask first**: accepting it writes a rule that
makes an agent wait for a person before using that path, so a route no rule
decides yet is surfaced instead of quietly allowed. There is no ranking and no
guess — one proposal for every path.

**Allow** and **Never** stay one click away. An allow rule records the access
as a stated rule; it cannot grant more than the service permission does, and a
new rule reads after the ones already there.

## Accepting one

Accepting a suggestion writes an organization rule with a network target:

```
host     api.example.com
path     /repos/*/issues
action   allow | allow + require approval | block
```

It is narrowed to the vaults the path was seen on, so learning one vault's
traffic does not open a path for the whole organization. The rule is an
ordinary one — it appears in the rules table, can be edited or deleted
there, is audited (`learned: true` in the audit metadata), and is enforced
when the call returns.

## Export and import

The panel's **Export** writes the whole span as a JSON document; **Import**
reads one. The file is the learned paths in the API's own shape, plus the one
thing an observation cannot know — the control chosen for each path:

```json
{
  "schema": "onecli.learning/v1",
  "exportedAt": "2026-12-12T21:00:00.000Z",
  "paths": [
    {
      "host": "api.example.com",
      "pathPattern": "/repos/*/issues",
      "methods": ["GET"],
      "requests": 12,
      "firstSeenAt": "2026-11-14T09:00:00.000Z",
      "lastSeenAt": "2026-12-12T18:22:00.000Z",
      "control": {
        "action": "ask",
        "rateLimit": null,
        "vaultSlugs": ["default"]
      }
    }
  ],
  "omitted": []
}
```

`control.action` is `allow`, `ask` or `deny`, and `rateLimit` is `{ "count": N,
"window": "minute" | "hour" | "day" }` on an allow (ask is an allow that waits).
Vaults are named by their **slug**, the only vault name that means something in
another deployment. A path seen on a vault with no slug cannot be named
portably, so it is listed under `omitted` instead of being silently widened.

An import **only creates rules**. It never edits, deletes or widens one:

- it previews first — the API's default is a dry run, and the panel always
  previews before Apply;
- a rule that already exists (same host, path, action, limit and vaults) is
  reported as `exists` and nothing is written, so re-importing a file is safe;
- an unknown vault slug, a limit on a deny, or a rule the deployment refuses is
  reported as `invalid` with its reason, per path — the rest still apply;
- at most 200 paths per document.

A typical use: export on a test deployment, edit `control.action` for the paths
that should tighten, and import on production.

## Turning it off

There is nothing to turn off. Learning does not observe, intercept or store
anything on its own: it is a read of the existing request log, shown to
admins. Ignore the section and it does nothing. Delete the rules it wrote
like any other rule.
