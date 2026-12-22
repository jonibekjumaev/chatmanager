import { baseApi } from '@/store/baseApi';
import type {
  AiUsage,
  AgentConfig,
  AgentConfigInput,
  NotifyHistoryItem,
  NotifySettings,
  PlaygroundResponse,
} from '@/lib/types';

export const agentApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    getAgentConfig: build.query<AgentConfig | null, void>({
      query: () => ({ url: '/agent-config' }),
      // A 404 means the shop has no settings yet. That is a normal first-run state; the page handles it.
      providesTags: ['AgentConfig'],
    }),
    getAiUsage: build.query<AiUsage, void>({
      query: () => ({ url: '/agent-config/usage' }),
      providesTags: ['AgentConfig'],
    }),
    saveAgentConfig: build.mutation<AgentConfig, AgentConfigInput>({
      query: (body) => ({ url: '/agent-config', method: 'PUT', body }),
      invalidatesTags: ['AgentConfig'],
    }),
    playground: build.mutation<
      PlaygroundResponse,
      { config?: AgentConfigInput; messages: { role: 'user' | 'assistant'; text: string }[] }
    >({
      query: (body) => ({ url: '/agent-config/playground', method: 'POST', body }),
    }),

    getNotifySettings: build.query<NotifySettings, void>({
      query: () => ({ url: '/notify-settings' }),
      providesTags: ['Notify'],
    }),
    patchNotifySettings: build.mutation<NotifySettings, { channel?: 'telegram' | 'call'; phone?: string | null }>({
      query: (body) => ({ url: '/notify-settings', method: 'PATCH', body }),
      invalidatesTags: ['Notify'],
    }),
    telegramLink: build.mutation<{ url: string; expiresInSeconds: number }, void>({
      query: () => ({ url: '/notify-settings/telegram-link', method: 'POST' }),
    }),
    disconnectTelegram: build.mutation<NotifySettings, void>({
      query: () => ({ url: '/notify-settings/telegram', method: 'DELETE' }),
      invalidatesTags: ['Notify'],
    }),
    sendTestNotification: build.mutation<{ notificationId: string }, void>({
      query: () => ({ url: '/notify-settings/test', method: 'POST' }),
      invalidatesTags: ['Notify'],
    }),
    notifyHistory: build.query<{ items: NotifyHistoryItem[] }, void>({
      query: () => ({ url: '/notify-settings/history?limit=10' }),
      providesTags: ['Notify'],
    }),
  }),
});
export const {
  useGetAgentConfigQuery,
  useGetAiUsageQuery,
  useSaveAgentConfigMutation,
  usePlaygroundMutation,
  useGetNotifySettingsQuery,
  usePatchNotifySettingsMutation,
  useTelegramLinkMutation,
  useDisconnectTelegramMutation,
  useSendTestNotificationMutation,
  useNotifyHistoryQuery,
} = agentApi;
