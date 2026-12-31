import { and, eq } from 'drizzle-orm';
import { Queue } from 'bullmq';
import { Db } from '../db/db.service';
import { ownerNotifications } from '../db/schema';
import { NotifyJob } from '../queue/queue.constants';

export type NotificationKind = 'lead' | 'handoff' | 'test' | 'subscription';

/**
 * Step 1 of telling the owner: write the intent in the SAME transaction as the lead or
 * handoff itself. If that transaction commits, the owner will be told eventually, even if
 * Redis or Telegram is down right now. Returns the notification id, or the existing one
 * when this exact event was already recorded (a retried job must not alert twice).
 */
export async function recordNotification(
  tx: Db,
  tenantId: string,
  kind: NotificationKind,
  refId: string,
): Promise<{ id: string; created: boolean }> {
  const [row] = await tx
    .insert(ownerNotifications)
    .values({ tenantId, kind, refId })
    .onConflictDoNothing()
    .returning({ id: ownerNotifications.id });
  if (row) return { id: row.id, created: true };
  const [existing] = await tx
    .select({ id: ownerNotifications.id })
    .from(ownerNotifications)
    .where(and(eq(ownerNotifications.kind, kind), eq(ownerNotifications.refId, refId)));
  return { id: existing.id, created: false };
}

/**
 * Step 2, after the commit: put the job on the queue. Failure here is not fatal: the row
 * stays `pending` and the sweeper queues it again.
 */
export async function dispatchNotification(
  queue: Pick<Queue<NotifyJob>, 'add'>,
  tenantId: string,
  notificationId: string,
  log?: { warn(msg: string): void; log?(msg: string): void },
): Promise<void> {
  try {
    await queue.add('notify', { tenantId, notificationId }, { jobId: `notify-${notificationId}` });
    log?.log?.(`queued owner notification ${notificationId}`);
  } catch (e) {
    log?.warn(`could not queue notification ${notificationId}; the sweeper will retry: ${(e as Error).message}`);
  }
}
