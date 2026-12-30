import { baseApi } from '@/store/baseApi';
import type { CreatedInvitation, Invitation, TeamMember } from '@/lib/types';

export const teamApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    listMembers: build.query<TeamMember[], void>({
      query: () => ({ url: '/team/members' }),
      providesTags: ['Team'],
    }),
    removeMember: build.mutation<null, string>({
      query: (id) => ({ url: `/team/members/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Team'],
    }),
    listInvitations: build.query<Invitation[], void>({
      query: () => ({ url: '/team/invitations' }),
      providesTags: ['Team'],
    }),
    createInvitation: build.mutation<CreatedInvitation, { role: 'owner' | 'operator' }>({
      query: (body) => ({ url: '/team/invitations', method: 'POST', body }),
      invalidatesTags: ['Team'],
    }),
    revokeInvitation: build.mutation<null, string>({
      query: (id) => ({ url: `/team/invitations/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Team'],
    }),
  }),
});
export const {
  useListMembersQuery,
  useRemoveMemberMutation,
  useListInvitationsQuery,
  useCreateInvitationMutation,
  useRevokeInvitationMutation,
} = teamApi;
