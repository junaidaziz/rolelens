# Verification record

What was run, where, and what it showed. Results that need paid providers are
marked; everything else runs with no API keys.

**Environment:** macOS (Apple silicon), Node 24.18, pnpm 11.17, Docker 29.9, Docker Compose v5.7.
**Verified from a fresh `git clone`** into an empty directory, and again by CI on every push.

## Reproducible with no API keys

```bash
pnpm install --frozen-lockfile
pnpm db:up
LLM_PROVIDER=fake EMBEDDING_PROVIDER=fake pnpm verify
```

| Check | Result |
|---|---|
| `pnpm format:check` | pass |
| `pnpm lint` | pass |
| `pnpm typecheck` | pass |
| API unit and integration tests (real Postgres with pgvector) | 222 passed; 93% line coverage, 81% branch coverage (the real Anthropic adapter is 27%: tests never call a paid API) |
| Web component tests | 34 passed |
| `pnpm build` (shared, API, Next.js production build) | pass |
| Browser tests (Playwright, whole stack in demo mode), including an axe accessibility scan | 8 passed |
| `docker compose up --build -d --wait` | all three containers healthy; API readiness and web respond 200 |
| `pnpm audit` | no known vulnerabilities |
| GitHub Actions (Ubuntu, Node 24): both jobs | pass |
| Load test, demo mode (`apps/api/scripts/load-test.mjs 50 5`) | 250 answers, 0 errors |

The first fresh-clone run failed one test: the job-queue concurrency test
asserted that twelve simultaneous claims take all six jobs at once. With
`FOR UPDATE SKIP LOCKED`, a claim that loses a race for a row can come back
empty; the job is taken on the next poll. The queue was right and the
assertion was too strict. The test now asserts the real guarantee (no job is
ever claimed twice, and all are claimed eventually).

The first GitHub Actions run failed its Docker job for a reason no local run had
shown: the API refused to start from an unmodified `.env.example`, because
`TRUST_PROXY_HOPS=0` was validated as "must be positive". My own `.env` did not
set it. Fixed, and a unit test now parses `.env.example` itself so the shipped
example can never again fail validation.

## Needs provider keys (costs money)

| Check | Result |
|---|---|
| Retrieval evaluation, `voyage-3.5`, 20 questions | [eval-retrieval.md](eval-retrieval.md) |
| Answer evaluation, `claude-opus-5-5`, 18 questions | 16/18 passed, 17/17 judged faithful. The two failures lost their search to the embedding rate limit and pass when asked again; explained in the README. [eval-answers.md](eval-answers.md) |
| Manual run of the full journey with real models | Done; the screenshots and [demo video](demo.mp4) are from it |

Evaluation results vary slightly between runs because the model's output does.

The real miss in an earlier answer evaluation (A14) was traced to passage balancing
and fixed: the resume now gets 6 passages, up from 2. It has been re-run with real
Claude since the fix and passes, citing the passage it missed before.

## Not verified

- **No other operating system or browser** than macOS and Chromium.
- **No load test against real models**; throughput there is bounded by provider rate limits, not by this code.
