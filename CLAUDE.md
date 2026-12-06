# RoleLens: conventions for AI coding assistants

Career Intelligence Assistant: a resume is compared against several job
postings; answers are grounded in those documents and cited. `PLAN.md` is the
spec. Work one milestone at a time and do not widen scope beyond it.

## Layout

- `apps/api`: NestJS API (ingestion, retrieval, chat, fit reports)
- `apps/web`: Next.js UI. Check the docs in `node_modules/next/dist/docs/`
  before touching it: the installed Next.js is newer than most training data.
- `packages/shared`: types and error codes used by both. Rebuild it
  (`pnpm --filter @rolelens/shared build`) after changing it.

## Commands

| Task | Command |
|---|---|
| Start Postgres | `pnpm db:up` |
| Dev servers (api :4000, web :3100) | `pnpm dev` |
| Lint / typecheck / test | `pnpm lint` / `pnpm typecheck` / `pnpm test` |
| API unit tests only (no database) | `pnpm --filter @rolelens/api test:unit` |
| New migration | edit `schema.prisma`, then `prisma migrate dev --create-only`, review the SQL |

Run lint, typecheck and tests before saying a change is done.

## Rules

1. **Pure core, thin edges.** Chunking, fusion, scoring, prompt building and
   budgeting are pure functions with no I/O, each with a `*.spec.ts` beside it.
   Controllers validate and delegate; they hold no logic.
2. **Providers stay behind interfaces.** Only `llm/` and `embeddings/` may
   import a vendor SDK. Everything else depends on `LlmGateway` /
   `EmbeddingGateway`.
3. **Tests never call paid APIs.** Use the fake gateways. Integration tests use
   the real Postgres from Docker (vector and full-text SQL are not mocked).
4. **Validate every boundary with Zod:** HTTP input, environment, LLM
   structured output, provider responses.
5. **Errors:** throw `AppError(code, userSafeMessage)` with a code from
   `packages/shared/src/errors.ts`. Never return raw errors to the client.
   Optional pipeline stages degrade (fall back) instead of failing the request.
6. **Privacy:** never log document text, questions or answers. Log ids, sizes,
   counts. Fixtures are synthetic; no real people.
7. **Every query is scoped by `workspaceId`.** It is the tenancy boundary.
8. **Scores are computed in code**, never taken from model output.
9. **Prompts** live in `apps/api/src/prompts/*.vN.md`. Changing one means a
   new version file and an updated snapshot test.
10. **Ask before adding a dependency** or changing the architecture.

## Gotchas

- Nest dependency injection needs constructor parameter classes imported as
  values, not `import type`. That lint rule is off on purpose.
- Claude API: no `temperature`/`top_p`, no assistant prefill, no forced
  `tool_choice`. Use `output_config.format` for structured output and
  `output_config.effort` for depth. Citations and structured output cannot be
  combined in one request. Always check `stop_reason`.
- The `chunks.embedding` and `chunks.tsv` columns are written with raw SQL;
  Prisma cannot type them.

## Style

TypeScript strict, no `any`. Small files with one reason to change. Comments
explain why, not what. Conventional Commits (`feat:`, `fix:`, `test:`,
`docs:`, `chore:`), small enough to review in one sitting.
