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

You are given the passages the assistant was shown, the assistant's workspace summary, and its answer.
- "faithful": false if the answer states any fact about the resume or a job posting that is not supported by the passages or the summary. Advice, suggestions and interview questions are not factual claims and never make an answer unfaithful.
- "unsupported_claims": quote each unsupported factual claim. Empty when faithful.
- "says_not_found": true if the answer tells the user the documents do not contain what they asked for.
Judge strictly and only from what you are given.`;

const env = loadEnv();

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
      const ws = await ingest(ctx, ['resume', 'strong', 'partial', 'poor']);
      const lines: string[] = [];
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
          const used = (trace.retrieved as { chunk_id: string; used: boolean }[])
            .filter((r) => r.used)
            .map((r) => r.chunk_id);
          const passages = await ctx.prisma.chunk.findMany({
            where: { id: { in: used } },
            select: { content: true },
          });
          const { data } = await llm.generateObject({
            purpose: 'eval_judge',
            model: env.ANSWER_MODEL,
            system: JUDGE_SYSTEM,
            prompt: `<passages>\n${passages.map((p) => p.content).join('\n---\n')}\n</passages>\n\n<question>\n${c.question}\n</question>\n\n<answer>\n${answer}\n</answer>`,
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

        if (problems.length === 0) totals.pass += 1;
        totals.cost += trace?.costUsd ?? 0;
        totals.latency += (trace?.timingsMs as { total?: number } | undefined)?.total ?? 0;
        lines.push(
          `| ${c.id} | ${c.question.slice(0, 60)} | ${problems.length ? 'FAIL' : 'pass'} | ${faithful} | ${citations} | ${problems.join('; ') || '-'} |`,
        );
        // A fresh conversation per question keeps cases independent.
        await ctx.prisma.message.deleteMany({ where: { conversationId: ws.conversationId } });
      }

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
