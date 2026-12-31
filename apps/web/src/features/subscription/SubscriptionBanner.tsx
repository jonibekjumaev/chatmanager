'use client';

import { useGetSubscriptionQuery, subscriptionText } from './subscriptionApi';

/** Shown to the owner only when it matters: the AI is off, or the period ends within 3 days. */
export function SubscriptionBanner() {
  const { data } = useGetSubscriptionQuery();
  if (!data || (data.active && data.daysLeft > 3)) return null;
  return (
    <div role="status" className="banner subscription-banner">
      {data.active ? (
        <span>{subscriptionText(data)}. Tugagach AI mijozlarga javob berishni to‘xtatadi. Davom ettirish uchun administrator bilan bog‘laning.</span>
      ) : (
        <span>
          {subscriptionText(data)}. <strong>AI mijozlarga javob bermayapti.</strong> Suhbatlar va ma’lumotlar saqlanadi, siz o‘zingiz javob bera olasiz.
          AI ni yoqish uchun administrator bilan bog‘laning.
        </span>
      )}
    </div>
  );
}
