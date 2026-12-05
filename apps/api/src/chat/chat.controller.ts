import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { ChatEvent, ConversationDto, TraceDto } from '@rolelens/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { rateLimits } from '../common/rate-limits';
import { parseWith } from '../common/validation';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { ChatService } from './chat.service';

export const MAX_QUESTION_CHARS = 4000;

const AskBody = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Type a question first.')
    .max(MAX_QUESTION_CHARS, `Keep your question under ${MAX_QUESTION_CHARS} characters.`),
  selected_job_id: z.string().uuid().nullish(),
});
const FeedbackBody = z.object({ value: z.enum(['up', 'down']).nullable() });

const HEARTBEAT_MS = 15_000;

@Controller('workspaces/:wid')
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly workspaces: WorkspacesService,
  ) {}

  @Get('conversations/:cid')
  async conversation(
    @Param('wid') wid: string,
    @Param('cid') cid: string,
  ): Promise<ConversationDto> {
    await this.workspaces.assertExists(wid);
    return this.chat.conversation(wid, cid);
  }

  /**
   * Ask a question. The response is a server-sent event stream:
   * status -> delta/citation ... -> done (or error, then done).
   *
   * Anything that can be refused outright (validation, not ready, rate
   * limits) is answered as a normal JSON error before the stream starts.
   */
  @Post('conversations/:cid/messages')
  @Throttle({ default: { limit: () => rateLimits.chat, ttl: 60_000 } })
  async ask(
    @Param('wid') wid: string,
    @Param('cid') cid: string,
    @Body() body: unknown,
    @Req() req: Request & { id?: string },
    @Res() res: Response,
  ): Promise<void> {
    await this.workspaces.assertExists(wid);
    const { content, selected_job_id: selectedJobId } = parseWith(AskBody, body);
    const prepared = await this.chat.prepare(wid, cid, content);

    // If the browser goes away (Stop button, closed tab) cancel the model
    // call so we stop paying for tokens nobody will read.
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // tell nginx-style proxies not to buffer
    });
    res.flushHeaders();
    const send = (event: ChatEvent) => {
      if (!res.writableEnded && !abort.signal.aborted)
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    // Comment lines keep idle connections open through proxies.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, HEARTBEAT_MS);

    try {
      for await (const event of this.chat.run(prepared, {
        selectedJobId,
        requestId: String(req.id ?? 'unknown'),
        signal: abort.signal,
      })) {
        send(event);
      }
    } finally {
      await prepared.release();
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  }

  @Post('messages/:mid/feedback')
  @HttpCode(204)
  async feedback(
    @Param('wid') wid: string,
    @Param('mid') mid: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.workspaces.assertExists(wid);
    await this.chat.feedback(wid, mid, parseWith(FeedbackBody, body).value);
  }

  /** Everything recorded about how an answer was produced. Powers the trace drawer. */
  @Get('messages/:mid/trace')
  async trace(@Param('wid') wid: string, @Param('mid') mid: string): Promise<TraceDto> {
    await this.workspaces.assertExists(wid);
    return this.chat.trace(wid, mid);
  }
}
