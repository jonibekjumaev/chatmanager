import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ConversationModeSchema } from '@chatmanager/shared';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { ConversationsService } from './conversations.service';

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(200).optional(),
});
const MessagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().min(0).optional(),
});
/** Optional: lets the dashboard retry a send after a network error without sending twice. */
const IdempotencyKey = z.string().min(8).max(100).regex(/^[\w.:-]+$/).optional();

const SendBody = z.object({ text: z.string().trim().min(1).max(4000) });
const ModeBody = z.object({ mode: ConversationModeSchema });

@UseGuards(AuthGuard)
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly svc: ConversationsService) {}

  @Get()
  list(@Auth() a: AuthContext, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.svc.list(a.tenantId, q.limit, q.cursor);
  }

  @Get(':id/messages')
  messages(
    @Auth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(MessagesQuery)) q: z.infer<typeof MessagesQuery>,
  ) {
    return this.svc.messages(a.tenantId, id, q);
  }

  @Post(':id/messages')
  send(
    @Auth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(SendBody)) body: z.infer<typeof SendBody>,
    @Headers('idempotency-key') key?: string,
  ) {
    const parsed = IdempotencyKey.safeParse(key);
    if (!parsed.success) throw new BadRequestException('Invalid Idempotency-Key');
    return this.svc.send(a.tenantId, id, body.text, parsed.data, { userId: a.userId });
  }

  @Patch(':id/mode')
  mode(
    @Auth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ModeBody)) body: z.infer<typeof ModeBody>,
  ) {
    return this.svc.setMode(a.tenantId, id, body.mode);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.markRead(a.tenantId, id);
  }
}
