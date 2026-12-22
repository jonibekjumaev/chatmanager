import { leads } from '../db/schema';
import { LeadDto } from '../events/events.service';

export function toLeadDto(l: typeof leads.$inferSelect): LeadDto {
  return {
    id: l.id,
    conversationId: l.conversationId,
    name: l.name,
    phone: l.phone,
    productId: l.productId,
    note: l.note,
    status: l.status,
    createdAt: l.createdAt.toISOString(),
  };
}
