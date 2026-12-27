# amplifica — repo map

Next.js 14 App Router + Supabase. A flywheel-investing simulator, a public
email-gated calculator, CRUD for the user's Amplicons and lines of credit, and
an investment-comparison engine.

**Start here:** `docs/PRODUCT-STATUS.md` is the full product and data-model
reference. This file is only about where code lives.

## The three rules

Enforced by `src/boundaries.test.ts`, not by discipline:

1. `app/` may import from `features/` and `shared/`. **Nothing imports `app/`.**
2. `features/X` may import from `shared/`, and from a feature in that test's
   `SHARED_FEATURES` allowlist (today: `simulator`). Not from other features.
3. `shared/` may import only from `shared/`.

`shared/` membership follows the import graph: a module two or more features use
belongs there. That is why the finance engine is `shared/` and `compare/` is a
feature.

## Where to point yourself

Read the CLAUDE.md in a folder that has one before reading its code. Tests sit
beside their source — **read `*.ts` first, and open `*.test.ts` only when
changing behavior.** In `compare/engine/` 31 of 50 files are tests; in
`shared/finance/`, 10 of 17.

| Task | Read | Files |
|---|---|---|
| Comparison math | `src/features/compare/engine/` | 50 (2.5k lines excl. tests) |
| Comparison UI | `src/features/compare/ui/` | 11 |
| Flywheel projection math | `src/shared/finance/` | 17 (0.9k lines excl. tests) |
| Simulator UI (both surfaces) | `src/features/simulator/` | 6 |
| A CRUD screen | `src/features/{amplicons,loc}/` | 3-5 each |
| Auth | `src/features/auth/data/` + `src/shared/supabase/` | ~8 |
| Anything routing | `src/app/` | — |

## The small features

| Feature | What it is |
|---|---|
| `amplicons/` | CRUD for amortized investments. `data/actions.ts` + two UI files. |
| `investments/` | Investment options, Amplicon splits, fund moves, value check-ins and the dashboard fund check (math in `shared/finance/fund-check.ts`, warning-only). `amplicons/` gets the option list as props from `app/`. |
| `loc/` | CRUD for lines of credit. `updateUtilization` deliberately has no user check — it leans on RLS. |
| `dashboard/` | Charts + forward projection: settings table (0012), save action, seeded projection, optionality meter. |
| `settings/` | Profile goals + theme toggle. |
| `projections/` | Thin composition over `features/simulator`; `data/actions.ts` owns the FormData contract that `SimInputsGrid`'s `name=` attributes must match. |
| `calculator/` | Public email-gated simulator. `data/actions.ts` writes leads via the **service-role** client and subscribes to Beehiiv. |
| `quiz/` | Temporary Instagram lead-gen quiz at `/quiz`: 15 questions, 8 archetypes, email gate, PDF. **Removable in one delete** (see its CLAUDE.md). Writes `quiz_submissions` and `leads` via the **service-role** client and subscribes to Beehiiv. |
| `amortization/` | A loan calculator that is **removable in one delete**: nothing outside the folder imports it, apart from `nav.ts` in the Sidebar. |
| `auth/` | login / signup / reset-password server actions. |
| `content/` | Owner-only content engine: idea inbox, per-format queues, sources. Routines write through `api/content/ingest`. Spec in `docs/superpowers/specs/2026-09-17-content-engine-design.md`. |

## Math guard

The model's numbers must not change unless Miguel asks for that change.
Before suggesting or making any change that could move a number the engine
produces, open with **⚠️ MATH WARNING** and say which outputs move and by
how much (a golden diff or a before/after probe). The math lives in
`shared/finance/`, `features/compare/engine/`, `features/dashboard/projection.ts`
and `features/simulator/{useSimulation,sim-values}.ts`; anything that changes
their inputs (defaults, FormData parsing, a renamed field) counts too. A
`PreToolUse` hook (`.claude/hooks/math-guard.sh`) stops for approval on any
edit to those files. A label-only or copy-only change says so explicitly.

## Conventions

- **Mutations are Server Actions.** No client-side DB calls, ever.
- **`requireUser()`** (`shared/supabase/auth.ts`) opens every protected page and
  action. Two callers deliberately opt out; that file names them.
- **`shared/forms.ts`** reads FormData. Note the documented quirk: the fallback
  applies only when a field is *absent*, so a cleared box yields 0.
- **RLS is the real security boundary.** Writes are additionally scoped
  `.eq("user_id", user.id)` as defense in depth, never instead of it.
- **No `as` on a value whose shape isn't proven.** Use `shared/guards.ts`: `isOneOf` for a value from a list,
  `mapKeys` for a full record, `isRecord`/`fieldOf` for unknown data, `messageOf` in a `catch`. `fromJson` is the
  one unchecked conversion, for jsonb this app wrote or a recorded API reply; anything a person or a model writes
  goes through zod.
- **Outcomes are discriminated unions**, handled in a `switch` with no `default`, so a new case fails the lint.
- **Lint limits are errors** (`.eslintrc.json`): complexity 15, nesting 3, 80 lines a function in `.ts`, 500 a file.
  Split the function rather than raising a limit or disabling the rule. The math files and the files that feed
  them are exempt from the size and cast rules, because they don't change without the math guard.
- `pnpm test` (Vitest), `pnpm typecheck`, `pnpm lint`, `pnpm build`. `.github/workflows/check.yml` runs the first three.
