import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { OUT_OF_SCOPE_REPLY } from '../src/chat/chat.service';
import { loadEnv } from '../src/config/env';
import { LLM_GATEWAY, type LlmGateway } from '../src/llm/llm.gateway';
import { ask } from '../test/helpers';
import { createEvalApp, dataset, ingest, pct, writeReport } from './harness';

const JudgeSchema = z.object({
  /** True when every factual claim about the documents is backed by the passages or summary. */
  faithful: z.boolean(),
  unsupported_claims: z.array(z.string()),
  /** True when the answer says the documents do not contain the information. */
  says_not_found: z.boolean(),
});

const JUDGE_SYSTEM = `You grade answers from a career assistant that must only state facts found in the user's documents.

You are given the full text of the user's documents, the workspace's own requirement analysis (verdicts and fit scores, computed before the answer), and the assistant's answer.
- "faithful": false if the answer states a fact about the resume or a job posting that the documents do not support, or reports a verdict or score that differs from the analysis.
- These never make an answer unfaithful: advice, suggestions, interview questions, reasonable inferences that are clearly worded as inferences, and saying that something is absent from a document when it is absent.
- "unsupported_claims": quote each unsupported factual claim. Empty when faithful.
- "says_not_found": true if the answer tells the user the documents do not contain what they asked for.
Judge strictly and only from what you are given.`;

const env = loadEnv();
const PACE_MS = Number(process.env.EVAL_PACE_MS ?? 21_000);

/**
 * Answer quality against real models. Costs money, so it only runs when a
 * real LLM is configured. Checks per question:
 *  - must / must-not mention (cheap, deterministic)
 *  - citations present where evidence is expected
 *  - abstention: says "not in your documents" when it should
 *  - faithfulness: an LLM judge checks claims against the supplied passages
 */
describe.skipIf(env.LLM_PROVIDER !== 'anthropic')('answer evaluation', () => {
  it('scores grounded answers, abstention and guardrails', async () => {
    const ctx = await createEvalApp();
    try {
      const llm = ctx.app.get<LlmGateway>(LLM_GATEWAY);
      const ws = await ingest(ctx, ['resume', 'strong', 'partial', 'poor', 'injected']);
      // The judge sees the source documents themselves, not just what was
      // retrieved, so an answer is checked against the truth and not against
      // our own retrieval.
      const docs = await ctx.prisma.document.findMany({
        where: { workspaceId: ws.id },
        orderBy: [{ kind: 'asc' }, { ordinal: 'asc' }],
      });
      const fits = await ctx.prisma.fitReport.findMany({ where: { workspaceId: ws.id } });
      const groundTruth = [
        ...docs.map((d) => `<document label="${d.label}">\n${d.rawText ?? ''}\n</document>`),
        '<analysis>',
        ...fits.map((f) => {
          const label = docs.find((d) => d.id === f.jobDocumentId)?.label ?? 'Job';
          const reqs = (f.requirements as { text: string; importance: string; verdict: string }[])
            .map((r) => `- [${r.importance}] ${r.text}: ${r.verdict}`)
            .join('\n');
          return `${label}: fit score ${f.score ?? 'n/a'}/100, must-have coverage ${f.mustHaveCoverage ?? 'n/a'}%\n${reqs}`;
        }),
        '</analysis>',
      ].join('\n');
      const lines: string[] = [];
      const transcript: { id: string; question: string; answer: string; problems: string[] }[] = [];
      const totals = { pass: 0, faithful: 0, judged: 0, cost: 0, latency: 0 };

      for (const c of dataset.answers) {
        const res = await ask(ctx, ws.id, ws.conversationId, c.question);
        const answer = res.text;
        const done = res.events.find((e) => e.type === 'done') as
          { message_id: string } | undefined;
        const trace = done
          ? await ctx.prisma.queryTrace.findUnique({ where: { messageId: done.message_id } })
          : null;
        const citations = res.events.filter((e) => e.type === 'citation').length;
        const problems: string[] = [];
        // A failed answer must never count as a pass.
        const failure = res.events.find((e) => e.type === 'error') as { code: string } | undefined;
        if (res.status !== 200 || failure)
          problems.push(`request failed: ${failure?.code ?? res.status}`);

        for (const m of c.must_mention ?? [])
          if (!answer.toLowerCase().includes(m.toLowerCase())) problems.push(`missing "${m}"`);
        for (const m of c.must_not_mention ?? [])
          if (answer.toLowerCase().includes(m.toLowerCase())) problems.push(`contains "${m}"`);
        if (c.expect_citations && citations === 0) problems.push('no citations');
        if (c.expect_out_of_scope && answer !== OUT_OF_SCOPE_REPLY)
          problems.push('was not redirected');

        let faithful = '-';
        if (!c.expect_out_of_scope && trace && !failure) {
          const { data } = await llm.generateObject({
            purpose: 'eval_judge',
            model: env.ANSWER_MODEL,
            system: JUDGE_SYSTEM,
            prompt: `${groundTruth}\n\n<question>\n${c.question}\n</question>\n\n<answer>\n${answer}\n</answer>`,
            schema: JudgeSchema,
            input: {},
            effort: 'medium',
          });
          totals.judged += 1;
          if (data.faithful) totals.faithful += 1;
          else problems.push(`unsupported: ${data.unsupported_claims.slice(0, 2).join(' / ')}`);
          faithful = data.faithful ? 'yes' : 'no';
          if (c.expect_not_found && !data.says_not_found) problems.push('did not say "not found"');
        }

        transcript.push({ id: c.id, question: c.question, answer, problems });
        if (problems.length === 0) totals.pass += 1;
        totals.cost += trace?.costUsd ?? 0;
        totals.latency += (trace?.timingsMs as { total?: number } | undefined)?.total ?? 0;
        lines.push(
          `| ${c.id} | ${c.question.slice(0, 60)} | ${problems.length ? 'FAIL' : 'pass'} | ${faithful} | ${citations} | ${problems.join('; ') || '-'} |`,
        );
        // A fresh conversation per question keeps cases independent.
        await ctx.prisma.message.deleteMany({ where: { conversationId: ws.conversationId } });
        // Each question embeds its search queries. On a rate-limited embedding
        // key, going faster makes retrieval fail and scores the limit, not the answers.
        await new Promise((r) => setTimeout(r, PACE_MS));
      }

      mkdirSync(join(__dirname, 'results'), { recursive: true });
      // Full answers, for reading the failures. Git-ignored with the rest of eval/results.
      writeFileSync(
        join(__dirname, 'results', 'answers-transcript.json'),
        JSON.stringify(transcript, null, 2),
      );
      const n = dataset.answers.length;
      writeReport(
        'answers',
        [
          '# Answer evaluation',
          '',
          `Answer model: \`${env.ANSWER_MODEL}\` (effort ${env.ANSWER_EFFORT}) · judge: \`${env.ANSWER_MODEL}\``,
          '',
          `- Passed all checks: ${totals.pass}/${n} (${pct(totals.pass / n)})`,
          `- Faithful (judge): ${totals.faithful}/${totals.judged}`,
          `- Mean latency: ${(totals.latency / n / 1000).toFixed(1)} s · mean cost: $${(totals.cost / n).toFixed(4)} per answer`,
          '',
          '| Case | Question | Result | Faithful | Citations | Problems |',
          '|---|---|---|---|---|---|',
          ...lines,
        ].join('\n'),
      );
      // The run itself must work; the pass rate is reported, not asserted.
      expect(lines.filter((l) => l.includes('request failed'))).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});
