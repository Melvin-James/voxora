import { baseApi } from '@/services/api/baseApi';
import type {
  ApiSuccessResponse,
  ChatMessage,
  ListRoomChatMessagesResponseData,
} from '@/types/api';

export interface ChatDisplayMessage extends ChatMessage {
  deliveryStatus?: 'sending' | 'failed';
  deliveryError?: string;
}

export interface ListRoomMessagesResponseClientData {
  messages: ChatDisplayMessage[];
  pagination: ListRoomChatMessagesResponseData['pagination'];
}

export interface ListRoomChatMessagesQueryArg {
  roomId: string;
  limit?: number;
  cursor?: string;
}

export interface SendChatMessageMutationArg {
  roomId: string;
  content: string;
  clientMessageId: string;
}

export interface EditChatMessageMutationArg {
  roomId: string;
  messageId: string;
  content: string;
}

export interface DeleteChatMessageMutationArg {
  roomId: string;
  messageId: string;
}

function sortMessagesNewestFirst(messages: ChatDisplayMessage[]): void {
  messages.sort((a, b) => {
    const timeDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return b.id.localeCompare(a.id);
  });
}

function upsertMessageIntoList(messages: ChatDisplayMessage[], incoming: ChatDisplayMessage): void {
  const existingIdx = messages.findIndex(
    (item) =>
      item.id === incoming.id ||
      (incoming.clientMessageId.length > 0 && item.clientMessageId === incoming.clientMessageId),
  );

  if (existingIdx !== -1) {
    messages[existingIdx] = incoming;
  } else {
    messages.unshift(incoming);
  }

  sortMessagesNewestFirst(messages);
}

export function upsertChatMessageInCache(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  message: ChatMessage,
): void {
  const normalized: ChatDisplayMessage = { ...message };
  dispatch(
    chatApi.util.updateQueryData('getRoomMessages', { roomId }, (draft) => {
      upsertMessageIntoList(draft.data.messages, normalized);
    }),
  );
}

export function upsertOptimisticMessageInCache(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  message: ChatDisplayMessage,
): void {
  dispatch(
    chatApi.util.updateQueryData('getRoomMessages', { roomId }, (draft) => {
      const exists = draft.data.messages.some(
        (item) => item.id === message.id || item.clientMessageId === message.clientMessageId,
      );
      if (!exists) {
        draft.data.messages.unshift({ ...message, deliveryStatus: 'sending' });
        sortMessagesNewestFirst(draft.data.messages);
      } else {
        upsertMessageIntoList(draft.data.messages, { ...message, deliveryStatus: 'sending' });
      }
    }),
  );
}

export function markOptimisticMessageFailedInCache(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  clientMessageId: string,
  errorMessage: string,
): void {
  dispatch(
    chatApi.util.updateQueryData('getRoomMessages', { roomId }, (draft) => {
      const target = draft.data.messages.find(
        (item) => item.clientMessageId === clientMessageId && item.deliveryStatus !== undefined,
      );
      if (target) {
        target.deliveryStatus = 'failed';
        target.deliveryError = errorMessage;
      }
    }),
  );
}

export function removeOptimisticMessageFromCache(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  clientMessageId: string,
): void {
  dispatch(
    chatApi.util.updateQueryData('getRoomMessages', { roomId }, (draft) => {
      const idx = draft.data.messages.findIndex(
        (item) => item.clientMessageId === clientMessageId && item.deliveryStatus !== undefined,
      );
      if (idx !== -1) {
        draft.data.messages.splice(idx, 1);
      }
    }),
  );
}

export function markChatMessageDeletedInCache(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  payload: { messageId: string; deletedAt: string },
): void {
  dispatch(
    chatApi.util.updateQueryData('getRoomMessages', { roomId }, (draft) => {
      const target = draft.data.messages.find((item) => item.id === payload.messageId);
      if (target) {
        target.deleted = true;
        target.content = null;
        target.deletedAt = payload.deletedAt;
        target.updatedAt = payload.deletedAt;
        delete target.deliveryStatus;
        delete target.deliveryError;
      }
    }),
  );
}

export const chatApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getRoomMessages: builder.query<
      ApiSuccessResponse<ListRoomMessagesResponseClientData>,
      ListRoomChatMessagesQueryArg
    >({
      query: ({ roomId, limit = 30, cursor }) => ({
        url: `/rooms/${roomId}/messages`,
        params: {
          limit,
          ...(cursor ? { cursor } : {}),
        },
      }),
      serializeQueryArgs: ({ endpointName, queryArgs }) => `${endpointName}:${queryArgs.roomId}`,
      merge: (currentCache, incoming, { arg }) => {
        if (!arg.cursor) {
          // Preserve pending optimistic entries and previously paged older messages without losing latest items.
          const merged = new Map<string, ChatDisplayMessage>();
          for (const existing of currentCache.data.messages) {
            if (existing.deliveryStatus) {
              merged.set(`client:${existing.clientMessageId}`, existing);
            } else {
              merged.set(`id:${existing.id}`, existing);
            }
          }

          for (const fresh of incoming.data.messages) {
            if (fresh.clientMessageId) {
              merged.delete(`client:${fresh.clientMessageId}`);
            }
            merged.set(`id:${fresh.id}`, fresh);
          }

          currentCache.success = incoming.success;
          currentCache.message = incoming.message;
          currentCache.data.messages = Array.from(merged.values());
          sortMessagesNewestFirst(currentCache.data.messages);
          if (currentCache.data.messages.length <= (arg.limit ?? 30)) {
            currentCache.data.pagination = incoming.data.pagination;
          }
          return;
        }

        const existingIds = new Set(currentCache.data.messages.map((m) => m.id));
        const existingClientIds = new Set(
          currentCache.data.messages.map((m) => m.clientMessageId).filter(Boolean),
        );
        for (const older of incoming.data.messages) {
          if (
            !existingIds.has(older.id) &&
            !(older.clientMessageId && existingClientIds.has(older.clientMessageId))
          ) {
            currentCache.data.messages.push(older);
            existingIds.add(older.id);
          }
        }
        sortMessagesNewestFirst(currentCache.data.messages);
        currentCache.data.pagination = incoming.data.pagination;
      },
      forceRefetch: ({ currentArg, previousArg }) => currentArg?.cursor !== previousArg?.cursor,
      providesTags: (_result, _error, arg) => [{ type: 'ChatMessages', id: `LIST-${arg.roomId}` }],
    }),

    sendChatMessage: builder.mutation<ApiSuccessResponse<ChatMessage>, SendChatMessageMutationArg>({
      query: ({ roomId, content, clientMessageId }) => ({
        url: `/rooms/${roomId}/messages`,
        method: 'POST',
        body: { content, clientMessageId },
      }),
      async onQueryStarted({ roomId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          upsertChatMessageInCache(dispatch, roomId, data.data);
        } catch {
          // Caller reconciles optimistic failed state explicitly.
        }
      },
    }),

    editChatMessage: builder.mutation<ApiSuccessResponse<ChatMessage>, EditChatMessageMutationArg>({
      query: ({ roomId, messageId, content }) => ({
        url: `/rooms/${roomId}/messages/${messageId}`,
        method: 'PATCH',
        body: { content },
      }),
      async onQueryStarted({ roomId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          upsertChatMessageInCache(dispatch, roomId, data.data);
        } catch {
          // Caller surfaces concise error feedback.
        }
      },
    }),

    deleteChatMessage: builder.mutation<
      ApiSuccessResponse<ChatMessage>,
      DeleteChatMessageMutationArg
    >({
      query: ({ roomId, messageId }) => ({
        url: `/rooms/${roomId}/messages/${messageId}`,
        method: 'DELETE',
      }),
      async onQueryStarted({ roomId, messageId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          markChatMessageDeletedInCache(dispatch, roomId, {
            messageId: data.data.id || messageId,
            deletedAt: data.data.deletedAt ?? new Date().toISOString(),
          });
        } catch {
          // Caller surfaces concise error feedback.
        }
      },
    }),
  }),
});

export const {
  useGetRoomMessagesQuery,
  useSendChatMessageMutation,
  useEditChatMessageMutation,
  useDeleteChatMessageMutation,
} = chatApi;
