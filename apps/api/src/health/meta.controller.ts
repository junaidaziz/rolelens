import { Controller, Get, Inject } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { MAX_QUESTION_CHARS } from '../chat/chat.controller';
import { ENV, type Env } from '../config/config.module';

/** Non-secret settings the UI needs: limits to validate against, and whether this is demo mode. */
@SkipThrottle()
@Controller('meta')
export class MetaController {
  constructor(@Inject(ENV) private readonly env: Env) {}

  @Get()
  meta() {
    return {
      demo_mode: this.env.LLM_PROVIDER === 'fake',
      llm_provider: this.env.LLM_PROVIDER,
      embedding_provider: this.env.EMBEDDING_PROVIDER,
      answer_model: this.env.LLM_PROVIDER === 'fake' ? 'fake-llm' : this.env.ANSWER_MODEL,
      max_upload_mb: this.env.MAX_UPLOAD_MB,
      max_jobs: this.env.MAX_JOBS_PER_WORKSPACE,
      max_question_chars: MAX_QUESTION_CHARS,
    };
  }
}
