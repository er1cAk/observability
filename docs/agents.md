# For coding agents

The repository ships guidance that agents can follow while they instrument a
service with this package:

|                  | Path                                                                      | What it is for                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Skill**        | [`skills/observability/SKILL.md`](../skills/observability/SKILL.md)       | A decision guide and checklist that Claude Code loads while it writes the code: setup per runtime, where spans go, attribute names, redaction, flush points, async bridging, tests, and what not to do. |
| **Review agent** | [`agents/observability-reviewer.md`](../agents/observability-reviewer.md) | A read-only subagent that audits an implementation against that checklist and returns findings ordered by severity.                                                                                     |
| **`AGENTS.md`**  | [`AGENTS.md`](../AGENTS.md)                                               | Points tools other than Claude Code to the same skill.                                                                                                                                                  |

The skill is the checklist; the agent only applies it. Each fact lives in
one place.

## Skill or agent?

- **The skill** works _while implementing_. It sits in the context of the
  session that writes the code, so the guidance shapes each decision as it is
  made (which preset, where the flush goes) and costs nothing extra. Use it
  by default. Claude Code loads it on its own when a task matches its
  description, such as "add tracing to this worker".
- **The agent** works _after implementing_. It runs in a separate context,
  reads the code without the implementer's assumptions, and returns only
  findings. That suits a review before merging, or a hunt for why traces are
  missing. It is the wrong tool for writing the code: its findings come back
  as a summary, and it cannot steer decisions as they happen.

## Install in a consuming repository

Pick one option.

**A. Claude Code plugin (skill and agent, updatable).** This repository is
also a plugin marketplace. In a Claude Code session:

```text
/plugin install observability --marketplace er1cAk/observability
```

Or from a shell, for example in a setup script:

```bash
claude plugin install observability --marketplace er1cAk/observability
```

To turn it on for everyone working in the repository, install it at project
scope:

```bash
claude plugin install observability@er1c-observability --scope project
```

That writes the plugin into `.claude/settings.json`, which you commit. Each
collaborator still runs the install command once per clone. Plugin skills
are namespaced: `/observability:observability`, and the agent is
`observability:observability-reviewer`.

**B. Copy the skill (no plugin system needed).** The npm package ships the
skill and the agent, so the copy matches the installed version:

```bash
mkdir -p .claude/skills .claude/agents
cp -R node_modules/@er1c/observability/skills/observability .claude/skills/
cp node_modules/@er1c/observability/agents/observability-reviewer.md .claude/agents/
```

Commit both. Copy them again after upgrading the package.

The skill points to the full docs at `node_modules/@er1c/observability/docs/`,
which the npm package also ships, with GitHub as the fallback.

**Other agents** (Codex, Cursor, …) read `AGENTS.md`. Add a line to yours:

```md
When adding or changing tracing, logging or OpenTelemetry, follow
node_modules/@er1c/observability/skills/observability/SKILL.md.
```

---

Back to the [start](README.md)
