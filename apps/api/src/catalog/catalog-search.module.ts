import { Module } from '@nestjs/common';
import { loadEnv } from '../config/env';
import { EMBEDDING_CLIENT, EmbeddingClient, GeminiEmbeddingClient, VoyageEmbeddingClient } from './embedding/embedding.client';
import { EmbeddingService } from './embedding/embedding.service';
import { ProductSearchService } from './search.service';

/** Search + embeddings: used by the AI agent, the API and the worker. */
@Module({
  providers: [
    {
      provide: EMBEDDING_CLIENT,
      useFactory: (): EmbeddingClient | null => {
        const env = loadEnv();
        if (!env.EMBEDDINGS_ENABLED) return null;
        if (env.EMBEDDINGS_PROVIDER === 'gemini') {
          if (!env.GEMINI_API_KEY) throw new Error('EMBEDDINGS_PROVIDER=gemini needs GEMINI_API_KEY');
          return new GeminiEmbeddingClient(env.GEMINI_API_KEY, env.EMBEDDING_MODEL || 'gemini-embedding-001');
        }
        if (!env.VOYAGE_API_KEY) throw new Error('EMBEDDINGS_ENABLED=true needs VOYAGE_API_KEY');
        return new VoyageEmbeddingClient(env.VOYAGE_API_KEY, env.EMBEDDING_MODEL || 'voyage-3.5');
      },
    },
    ProductSearchService,
    EmbeddingService,
  ],
  exports: [ProductSearchService, EmbeddingService, EMBEDDING_CLIENT],
})
export class CatalogSearchModule {}
