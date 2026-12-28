import { Module } from '@nestjs/common';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';

/** Service only: used by the AI agent (also in the worker, which has no HTTP/auth). */
@Module({ providers: [KnowledgeService], exports: [KnowledgeService] })
export class KnowledgeModule {}

/** The REST API for the dashboard. */
@Module({ imports: [KnowledgeModule], controllers: [KnowledgeController] })
export class KnowledgeApiModule {}
