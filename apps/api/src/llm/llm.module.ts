import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { AnthropicLlmGateway } from './anthropic.gateway';
import { FakeLlmGateway } from './fake.gateway';
import { LLM_GATEWAY } from './llm.gateway';

@Global()
@Module({
  providers: [
    {
      provide: LLM_GATEWAY,
      inject: [ENV],
      useFactory: (env: Env) => {
        if (env.LLM_PROVIDER === 'fake') {
          const fake = new FakeLlmGateway();
          fake.streamDelayMs = env.NODE_ENV === 'test' ? 0 : 20;
          return fake;
        }
        return new AnthropicLlmGateway(env.ANTHROPIC_API_KEY as string);
      },
    },
  ],
  exports: [LLM_GATEWAY],
})
export class LlmModule {}
