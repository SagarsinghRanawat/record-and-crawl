# Coding standards

How TypeScript is written here. Goal: code a teammate can read once and change safely. Clean code should explain
itself through naming and structure.

`/code-review` checks every change against this file; `npm run check` (ESLint with `typescript-eslint`, `tsc` in
strict mode, Vitest) enforces what tooling can. Where existing code differs from a rule, follow the surrounding code and
say so in the review.

## 1. Compiler and tooling

- `tsconfig.base.json` has `strict`, `noUncheckedIndexedAccess` and `noImplicitOverride`. Keep them on.
- Formatting follows ESLint (`eslint.config.js`); there is no Prettier. Never disable a lint rule without a comment
  saying why.
- ESLint enforces the checkable rules below in every package's source: nesting at most 2 levels, functions at most 40 lines, at most 3
  parameters (pass an options object instead), no nested ternaries, lines at most 140 characters, no empty blocks or
  functions. A violation is fixed, not disabled.
- Why: automated tools enforce the rules across the whole team, and consistency improves collaboration and reduces
  cognitive load.

## 2. Naming

- Variables and classes are nouns; functions are verbs (`compileWorkflow`, `replayRecording`).
- Booleans read as questions: `isActive`, `hasAccess`, `canRetry`.
- No unclear abbreviations or meaningless names (`x`, `d`, `temp`, `data2`). Short names only in tiny scopes, such as
  `i` in a loop.
- Use the words in [GLOSSARY.md](GLOSSARY.md) (Workflow, Recording, Replay, Item …).
- If a variable needs a comment to say what it holds, rename it.
- Why: short or meaningless names are a common error, and a good name explains its purpose without comments.

## 3. Functions

- One function, one job. A name with "and" (`validateAndSave`) is doing too much: split it.
- Keep functions short; extract well-named helpers instead of long blocks.
- Flatten logic with guard clauses and early returns. Nest no deeper than two levels.
- More than three parameters: take one options object.
- Annotate parameter and return types on exported functions; let TypeScript infer locals.
- Why: early returns significantly improve clarity, and deep nesting increases complexity and reduces readability.

## 4. Types

- No `any`. For a value whose type is not known yet, use `unknown` and narrow it.
- `interface` for object shapes; `type` for unions, intersections and aliases.
- Model states as discriminated unions, not bags of optional fields, so invalid states cannot be written.
- Handle every case of a union, with an `assertNever` default, so a new case fails to compile until it is handled.
- String-literal unions (or an `as const` array) instead of `enum`.
- Brand primitive IDs that could be confused (`type RecordingId = string & { readonly __brand: "RecordingId" }`).
- `readonly` for data that should not change; take `readonly T[]` for arrays you don't mutate.
- Prefer built-in utility types (`Pick`, `Omit`, `Partial`, `ReturnType`) over complex conditional or mapped types.

```ts
type LoadState =
  | { status: "loading" }
  | { status: "success"; items: Item[] }
  | { status: "error"; error: string };

function assertNever(value: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`);
}
```

## 5. Data at the boundaries

- Treat everything from outside the program as `unknown`: files read from disk (Workflows, Recordings, settings),
  `JSON.parse`, HTTP request bodies, messages from the page, environment variables.
- Validate it once, where it enters, with zod (as `packages/dsl` does for Workflows) and derive the type from the
  schema, so the schema is the one source of truth. Environment variables are read only in `packages/settings`.
- After validation, trust the type; don't re-check the same data deeper in.

## 6. Errors

- Messages say what failed and why, with the relevant value, in words a person can act on
  (`"Cannot replay recordings/x: it has no Workflow yet. Record it again."`). Never `"Error"` or
  `"Something went wrong"`.
- In `catch (error)`, `error` is `unknown`: narrow it before reading properties. When rethrowing, keep the original as
  `{ cause: error }`. Never swallow an error silently.

## 7. Comments

- Code says what; comments say why (a site's quirk, a workaround, a trade-off).
- Replace a comment that restates the code with a well-named helper (`if (isActiveUser(user))`).
- No commented-out code.
- Why: commenting obvious code is a common error. Clean code should explain itself through naming and structure.

## 8. Simplicity

- The simplest solution that meets today's need. No speculative abstractions, frameworks or configuration for needs
  that don't exist yet, and no second way to do what the code already does.
- No premature optimization; optimize only with a measured reason.
- Clear over clever: if a one-liner needs a second read, expand it.
- Why: the common overengineering mistakes are too many abstractions, premature optimization and designing for
  imaginary future needs. Clean code values simplicity over cleverness.

## 9. Structure

- Code is grouped by package and feature (see AGENTS.md, "Where things live"), not by file kind.
- No circular imports between packages or files. Each package exports from one `index.ts`; avoid other barrels.
- Keep side effects (files, network, browser, time, randomness) at the edges so core logic stays pure and testable.

## 10. Tests

- Write the test first, see it fail, then make it pass (the `tdd` skill).
- Test business logic, utilities and integrations, and add a test for every bug fix.
- Test behaviour through a package's public API, not its internals, so tests survive refactoring.
- Tests live in each package's `test/` folder and run against the Practice site only (AGENTS.md).
- Why: tests are the safety net for refactoring, and they protect clean code from breaking over time.

## Before finishing

Check the change against this list and report any item that does not hold:

- [ ] Existing tests were read first; new or changed tests were written before the code (red, then green)
- [ ] No `any`; outside data is validated where it enters
- [ ] The code explains itself: names are descriptive, functions do one thing, nesting is shallow
- [ ] Every union case is handled, with an exhaustive check
- [ ] Error messages are specific and actionable
- [ ] Comments explain why, not what; no commented-out code
- [ ] No unnecessary abstraction or second way of doing something
- [ ] `npm run check` passes
