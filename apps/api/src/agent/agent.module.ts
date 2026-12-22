import { Module } from '@nestjs/common';
import { CatalogSearchModule } from '../catalog/catalog-search.module';
import { loadEnv } from '../config/env';
import { AnthropicLlmClient } from '../llm/anthropic.client';
import { LLM_CLIENT } from '../llm/llm.client';
import { AGENT_OPTIONS, AgentOptions, AgentService } from './agent.service';

@Module({
  imports: [CatalogSearchModule],
  providers: [
    {
      provide: LLM_CLIENT,
      useFactory: () => {
        const env = loadEnv();
        return new AnthropicLlmClient({ model: env.LLM_MODEL, effort: env.LLM_EFFORT });
      },
    },
    {
      provide: AGENT_OPTIONS,
      useFactory: (): AgentOptions => {
        const env = loadEnv();
        // Replies are short chat messages; the budget also covers adaptive thinking.
        return { historyLimit: env.AI_HISTORY_LIMIT, maxSteps: env.AI_MAX_STEPS, maxTokens: 4096 };
      },
    },
    AgentService,
  ],
  exports: [AgentService],
})
export class AgentModule {}
