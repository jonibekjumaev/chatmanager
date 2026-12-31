'use client';

import { useState } from 'react';
import { useT } from '@/i18n';
import { shortTime } from '@/lib/format';
import type { CreatedInvitation, TeamMember } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useAppSelector } from '@/store';
import {
  useCreateInvitationMutation,
  useListInvitationsQuery,
  useListMembersQuery,
  useRemoveMemberMutation,
  useRevokeInvitationMutation,
} from './teamApi';

const ROLE: Record<string, string> = { owner: 'Ega', operator: 'Operator' };

/** The team: who works in the shop, and links to invite more people. Owner only. */
export function TeamPage() {
  const t = useT();
  const myId = useAppSelector((s) => s.auth.user?.id);
  const members = useListMembersQuery();
  const invites = useListInvitationsQuery();
  const active = (members.data ?? []).filter((m) => m.status === 'active');

  return (
    <div className="page">
      <header className="pane-head">
        <h2>{t('Jamoa')}</h2>
      </header>
      <div className="page-body">
        <p className="muted small">
          {t('Operator Suhbatlar, Buyurtmalar, Mijozlar va Mahsulotlarni ko‘radi. Sozlamalar va jamoa faqat ega uchun.')}
        </p>
        {members.isLoading && <p className="muted">{t('Yuklanmoqda…')}</p>}
        {members.isError && (
          <div>
            <p role="alert" className="error">{t(errorText(members.error))}</p>
            <button onClick={() => members.refetch()}>{t('Qayta urinish')}</button>
          </div>
        )}
        <div className="cards" aria-label={t('Xodimlar')}>
          {active.map((m) => (
            <Member key={m.id} member={m} isMe={m.userId === myId} lastOwner={m.role === 'owner' && active.filter((x) => x.role === 'owner').length <= 1} />
          ))}
        </div>

        <h3>{t('Taklif qilish')}</h3>
        <Invite />
        {(invites.data ?? []).length > 0 && (
          <>
            <h4>{t('Kutilayotgan takliflar')}</h4>
            <div className="cards">
              {(invites.data ?? []).map((i) => (
                <PendingInvite key={i.id} id={i.id} role={i.role} expiresAt={i.expiresAt} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Member({ member, isMe, lastOwner }: { member: TeamMember; isMe: boolean; lastOwner: boolean }) {
  const t = useT();
  const [remove, removing] = useRemoveMemberMutation();
  const [confirm, setConfirm] = useState(false);
  return (
    <article className="card-row">
      <h3>
        {member.name} {isMe && <span className="muted small">({t('siz')})</span>}
      </h3>
      <p className="muted small">
        {t(ROLE[member.role] ?? member.role)} · {member.phone ?? t('telefonsiz')}
      </p>
      {removing.isError && <p role="alert" className="error small">{t(errorText(removing.error))}</p>}
      <div className="row-actions">
        {lastOwner ? (
          <span className="muted small">{t('Oxirgi ega o‘chirilmaydi')}</span>
        ) : confirm ? (
          <>
            <button className="danger" disabled={removing.isLoading} onClick={() => remove(member.id)}>
              {t('Ha, o‘chirish')}
            </button>
            <button className="link" onClick={() => setConfirm(false)}>
              {t('Bekor')}
            </button>
          </>
        ) : (
          <button className="link" onClick={() => setConfirm(true)}>
            {t('Jamoadan o‘chirish')}
          </button>
        )}
      </div>
    </article>
  );
}

function Invite() {
  const t = useT();
  const [role, setRole] = useState<'operator' | 'owner'>('operator');
  const [create, creating] = useCreateInvitationMutation();
  const [created, setCreated] = useState<CreatedInvitation | null>(null);
  const [copied, setCopied] = useState(false);

  async function make() {
    setCopied(false);
    const r = await create({ role });
    if ('data' in r && r.data) setCreated(r.data);
  }
  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch {
      /* the link is shown in a field: the person can copy it by hand */
    }
  }

  return (
    <div className="stack">
      <label>
        {t('Rol')}
        <select value={role} onChange={(e) => setRole(e.target.value as 'operator' | 'owner')}>
          <option value="operator">{t('Operator: suhbat, buyurtma, mijoz')}</option>
          <option value="owner">{t('Ega: hamma narsa')}</option>
        </select>
      </label>
      <button disabled={creating.isLoading} onClick={make}>
        {t('Havola yaratish')}
      </button>
      {creating.isError && <p role="alert" className="error">{t(errorText(creating.error))}</p>}
      {created && (
        <div className="stack" role="status">
          <label>
            {t('Havolani xodimga yuboring (bir marta ishlaydi, 48 soat amal qiladi)')}
            <input readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <button onClick={copy}>{copied ? t('Nusxa olindi') : t('Nusxa olish')}</button>
          <p className="muted small">{t('Bu havola boshqa ko‘rsatilmaydi. Yo‘qotsangiz, yangisini yarating.')}</p>
        </div>
      )}
    </div>
  );
}

function PendingInvite({ id, role, expiresAt }: { id: string; role: string; expiresAt: string }) {
  const t = useT();
  const [revoke, revoking] = useRevokeInvitationMutation();
  return (
    <article className="card-row">
      <p>
        {t('{role} · {time} gacha', { role: t(ROLE[role] ?? role), time: shortTime(expiresAt) })}
      </p>
      {revoking.isError && <p role="alert" className="error small">{t(errorText(revoking.error))}</p>}
      <div className="row-actions">
        <button className="link" disabled={revoking.isLoading} onClick={() => revoke(id)}>
          {t('Bekor qilish')}
        </button>
      </div>
    </article>
  );
}
