import { Module } from '@nestjs/common';
import { loadEnv } from '../config/env';
import { EMBEDDING_CLIENT, EmbeddingClient, VoyageEmbeddingClient } from './embedding/embedding.client';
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
        if (!env.VOYAGE_API_KEY) throw new Error('EMBEDDINGS_ENABLED=true needs VOYAGE_API_KEY');
        return new VoyageEmbeddingClient(env.VOYAGE_API_KEY, env.EMBEDDING_MODEL);
      },
    },
    ProductSearchService,
    EmbeddingService,
  ],
  exports: [ProductSearchService, EmbeddingService, EMBEDDING_CLIENT],
})
export class CatalogSearchModule {}
