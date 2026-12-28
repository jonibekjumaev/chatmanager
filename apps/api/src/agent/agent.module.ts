import { Module } from '@nestjs/common';
import { CatalogSearchModule } from '../catalog/catalog-search.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { loadEnv } from '../config/env';
import { createLlmClient } from '../llm/llm.factory';
import { LLM_CLIENT } from '../llm/llm.client';
import { AutoReturnService } from './auto-return.service';
import { AGENT_OPTIONS, AgentOptions, AgentService } from './agent.service';

@Module({
  imports: [CatalogSearchModule, KnowledgeModule],
  providers: [
    {
      provide: LLM_CLIENT,
      useFactory: () => {
        return createLlmClient(loadEnv());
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
    AutoReturnService,
  ],
  exports: [AgentService, AutoReturnService],
})
export class AgentModule {}
