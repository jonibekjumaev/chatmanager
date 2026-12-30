'use client';

import { useState } from 'react';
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
  const myId = useAppSelector((s) => s.auth.user?.id);
  const members = useListMembersQuery();
  const invites = useListInvitationsQuery();
  const active = (members.data ?? []).filter((m) => m.status === 'active');

  return (
    <div className="page">
      <header className="pane-head">
        <h2>Jamoa</h2>
      </header>
      <div className="page-body">
        <p className="muted small">
          Operator Suhbatlar, Buyurtmalar, Mijozlar va Mahsulotlarni ko‘radi. Sozlamalar va jamoa faqat ega uchun.
        </p>
        {members.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {members.isError && (
          <div>
            <p role="alert" className="error">{errorText(members.error)}</p>
            <button onClick={() => members.refetch()}>Qayta urinish</button>
          </div>
        )}
        <div className="cards" aria-label="Xodimlar">
          {active.map((m) => (
            <Member key={m.id} member={m} isMe={m.userId === myId} lastOwner={m.role === 'owner' && active.filter((x) => x.role === 'owner').length <= 1} />
          ))}
        </div>

        <h3>Taklif qilish</h3>
        <Invite />
        {(invites.data ?? []).length > 0 && (
          <>
            <h4>Kutilayotgan takliflar</h4>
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
  const [remove, removing] = useRemoveMemberMutation();
  const [confirm, setConfirm] = useState(false);
  return (
    <article className="card-row">
      <h3>
        {member.name} {isMe && <span className="muted small">(siz)</span>}
      </h3>
      <p className="muted small">
        {ROLE[member.role]} · {member.phone ?? 'telefonsiz'}
      </p>
      {removing.isError && <p role="alert" className="error small">{errorText(removing.error)}</p>}
      <div className="row-actions">
        {lastOwner ? (
          <span className="muted small">Oxirgi ega o‘chirilmaydi</span>
        ) : confirm ? (
          <>
            <button className="danger" disabled={removing.isLoading} onClick={() => remove(member.id)}>
              Ha, o‘chirish
            </button>
            <button className="link" onClick={() => setConfirm(false)}>
              Bekor
            </button>
          </>
        ) : (
          <button className="link" onClick={() => setConfirm(true)}>
            Jamoadan o‘chirish
          </button>
        )}
      </div>
    </article>
  );
}

function Invite() {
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
        Rol
        <select value={role} onChange={(e) => setRole(e.target.value as 'operator' | 'owner')}>
          <option value="operator">Operator: suhbat, buyurtma, mijoz</option>
          <option value="owner">Ega: hamma narsa</option>
        </select>
      </label>
      <button disabled={creating.isLoading} onClick={make}>
        Havola yaratish
      </button>
      {creating.isError && <p role="alert" className="error">{errorText(creating.error)}</p>}
      {created && (
        <div className="stack" role="status">
          <label>
            Havolani xodimga yuboring (bir marta ishlaydi, 48 soat amal qiladi)
            <input readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <button onClick={copy}>{copied ? 'Nusxa olindi' : 'Nusxa olish'}</button>
          <p className="muted small">Bu havola boshqa ko‘rsatilmaydi. Yo‘qotsangiz, yangisini yarating.</p>
        </div>
      )}
    </div>
  );
}

function PendingInvite({ id, role, expiresAt }: { id: string; role: string; expiresAt: string }) {
  const [revoke, revoking] = useRevokeInvitationMutation();
  return (
    <article className="card-row">
      <p>
        {ROLE[role]} · {shortTime(expiresAt)} gacha
      </p>
      {revoking.isError && <p role="alert" className="error small">{errorText(revoking.error)}</p>}
      <div className="row-actions">
        <button className="link" disabled={revoking.isLoading} onClick={() => revoke(id)}>
          Bekor qilish
        </button>
      </div>
    </article>
  );
}
