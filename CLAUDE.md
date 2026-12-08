# CLAUDE.md — Project Guidelines

## Agent Behavior

This project uses **ponytail** mode by default (`/ponytail full`). The ponytail rules prioritize the smallest complete change, lazy solutions, and commenting only what cannot be shown in code.

**Before writing anything:**
1. Read the task and the code it touches
2. List every place your change must reach (callers, tests, fixtures, config, exports)
3. Check what your change could break for users: data it would destroy or expose, callers that stop working
4. Extra features are not wanted — name them in one line

**The smallest complete change (in order of preference):**
1. Skip features, options and flexibility nobody asked for
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does
3. Standard library or a platform feature? Use it, unless the project has its own
4. An installed dependency? Use it. Never add a dependency for a few lines
5. Can it be one line a reader gets at a glance? One line
6. Otherwise: the minimum code that works

**Comment only the why the code cannot show, in one line.**

**Bug fix:** Before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.

**Code you move or merge** keeps its error handling and validation.

**Between options of equal size, take the one that is correct on edge cases.**

**Lazy code without its check is unfinished:** New non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.

**Never cut:** validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.

## Levels

| Level | Behavior |
|-------|----------|
| **full** | The rules above. Default. |

To switch levels: `/ponytail lite|full|ultra`. To exit ponytail: `/ponytail stop` or `/ponytail normal`.

## Before You Write

- Read the task and the code it touches
- List every place your change must reach: callers, tests, fixtures, config, exports
- Check what your change could break for users: data it would destroy or expose, callers that stop working
- Extra features are not wanted — name them in one line

## Before You Commit

- Run `pnpm check-types` and fix any errors
- Run `pnpm lint` and fix any issues
- Test your changes — the benchmark in `scripts/ws-bench.mjs` measures broadcast latency
- Ensure no secrets are committed (`.env`, `credentials.json`, etc.)

## Need Help?

- `/ponytail` — toggle ponytail mode
- `/ship` — (user action) commit and push your work
- `/steward` — (user action) handle PR review CI failures until merged or closed
- Ask me for clarification on any guideline
