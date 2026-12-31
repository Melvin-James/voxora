import { baseApi } from '@/services/api/baseApi';
import type {
  ApiSuccessResponse,
  CastVoteResponseData,
  ListRoomPollsResponseData,
  Poll,
  PollResultsData,
  PollStatus,
} from '@/types/api';

export interface ListRoomPollsQueryArg {
  roomId: string;
  status?: PollStatus;
  limit?: number;
  cursor?: string;
}

export interface GetPollDetailsQueryArg {
  roomId: string;
  pollId: string;
}

export interface GetPollResultsQueryArg {
  roomId: string;
  pollId: string;
}

export interface CreatePollMutationArg {
  roomId: string;
  question: string;
  options: string[];
}

export interface EditDraftPollMutationArg {
  roomId: string;
  pollId: string;
  question?: string;
  options?: Array<{ id?: string; text: string }>;
}

export interface PollTransitionMutationArg {
  roomId: string;
  pollId: string;
}

export interface CastVoteMutationArg {
  roomId: string;
  pollId: string;
  optionId: string;
}

const POLL_FILTER_SCOPES: ReadonlyArray<PollStatus | undefined> = [
  undefined,
  'draft',
  'active',
  'closed',
];

function sortPollsNewestFirst(polls: Poll[]): void {
  polls.sort((a, b) => {
    const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (diff !== 0) {
      return diff;
    }
    return b.id.localeCompare(a.id);
  });
}

export function syncPollAcrossRoomLists(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  updatedPoll: Poll,
): void {
  for (const statusScope of POLL_FILTER_SCOPES) {
    dispatch(
      pollsApi.util.updateQueryData(
        'getRoomPolls',
        statusScope ? { roomId, status: statusScope } : { roomId },
        (draft) => {
          const matchesScope = !statusScope || updatedPoll.status === statusScope;
          const existingIdx = draft.data.polls.findIndex((item) => item.id === updatedPoll.id);

          if (!matchesScope) {
            if (existingIdx !== -1) {
              draft.data.polls.splice(existingIdx, 1);
            }
            return;
          }

          if (existingIdx !== -1) {
            draft.data.polls[existingIdx] = updatedPoll;
          } else {
            draft.data.polls.unshift(updatedPoll);
            sortPollsNewestFirst(draft.data.polls);
          }
        },
      ),
    );
  }
}

export function syncClosedPollStatusAcrossRoomLists(
  dispatch: (action: unknown) => unknown,
  roomId: string,
  pollId: string,
  updatedAt: string,
): void {
  for (const statusScope of POLL_FILTER_SCOPES) {
    dispatch(
      pollsApi.util.updateQueryData(
        'getRoomPolls',
        statusScope ? { roomId, status: statusScope } : { roomId },
        (draft) => {
          const existingIdx = draft.data.polls.findIndex((item) => item.id === pollId);
          if (existingIdx === -1) {
            return;
          }
          const existingPoll = draft.data.polls[existingIdx]!;
          const closedPoll: Poll = {
            ...existingPoll,
            status: 'closed',
            closedAt: existingPoll.closedAt ?? updatedAt,
            updatedAt,
          };
          if (statusScope && statusScope !== 'closed') {
            draft.data.polls.splice(existingIdx, 1);
          } else {
            draft.data.polls[existingIdx] = closedPoll;
          }
        },
      ),
    );
  }
}

export const pollsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getRoomPolls: builder.query<
      ApiSuccessResponse<ListRoomPollsResponseData>,
      ListRoomPollsQueryArg
    >({
      query: ({ roomId, status, limit = 20, cursor }) => ({
        url: `/rooms/${roomId}/polls`,
        params: {
          ...(status ? { status } : {}),
          limit,
          ...(cursor ? { cursor } : {}),
        },
      }),
      serializeQueryArgs: ({ endpointName, queryArgs }) =>
        `${endpointName}:${queryArgs.roomId}:${queryArgs.status ?? 'all'}`,
      merge: (currentCache, incoming, { arg }) => {
        if (!arg.cursor) {
          currentCache.success = incoming.success;
          currentCache.message = incoming.message;
          currentCache.data = incoming.data;
          return;
        }

        const seen = new Set(currentCache.data.polls.map((poll) => poll.id));
        for (const poll of incoming.data.polls) {
          if (!seen.has(poll.id)) {
            currentCache.data.polls.push(poll);
            seen.add(poll.id);
          }
        }
        currentCache.data.pagination = incoming.data.pagination;
      },
      forceRefetch: ({ currentArg, previousArg }) => currentArg?.cursor !== previousArg?.cursor,
      providesTags: (result, _error, arg) => [
        { type: 'Polls', id: `LIST-${arg.roomId}-${arg.status ?? 'all'}` },
        ...(result?.data.polls ?? []).map((poll) => ({ type: 'Polls' as const, id: poll.id })),
      ],
    }),

    getPollDetails: builder.query<ApiSuccessResponse<Poll>, GetPollDetailsQueryArg>({
      query: ({ roomId, pollId }) => `/rooms/${roomId}/polls/${pollId}`,
      providesTags: (_result, _error, arg) => [{ type: 'Polls', id: arg.pollId }],
    }),

    getPollResults: builder.query<ApiSuccessResponse<PollResultsData>, GetPollResultsQueryArg>({
      query: ({ roomId, pollId }) => `/rooms/${roomId}/polls/${pollId}/results`,
      providesTags: (_result, _error, arg) => [
        { type: 'Polls', id: `RESULTS-${arg.pollId}` },
        { type: 'Polls', id: `RESULTS-ROOM-${arg.roomId}` },
      ],
    }),

    createPoll: builder.mutation<ApiSuccessResponse<Poll>, CreatePollMutationArg>({
      query: ({ roomId, question, options }) => ({
        url: `/rooms/${roomId}/polls`,
        method: 'POST',
        body: { question, options },
      }),
      async onQueryStarted({ roomId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const created = data.data;
          dispatch(
            pollsApi.util.upsertQueryData(
              'getPollDetails',
              { roomId, pollId: created.id },
              {
                success: true,
                message: data.message,
                data: created,
              },
            ),
          );
          syncPollAcrossRoomLists(dispatch, roomId, created);
        } catch {
          // Form handles validation and operational errors cleanly.
        }
      },
    }),

    editDraftPoll: builder.mutation<ApiSuccessResponse<Poll>, EditDraftPollMutationArg>({
      query: ({ roomId, pollId, question, options }) => ({
        url: `/rooms/${roomId}/polls/${pollId}`,
        method: 'PATCH',
        body: {
          ...(question !== undefined ? { question } : {}),
          ...(options !== undefined ? { options } : {}),
        },
      }),
      async onQueryStarted({ roomId, pollId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const updated = data.data;
          dispatch(
            pollsApi.util.upsertQueryData(
              'getPollDetails',
              { roomId, pollId },
              {
                success: true,
                message: data.message,
                data: updated,
              },
            ),
          );
          syncPollAcrossRoomLists(dispatch, roomId, updated);
        } catch {
          // Form handles errors cleanly.
        }
      },
    }),

    publishPoll: builder.mutation<ApiSuccessResponse<Poll>, PollTransitionMutationArg>({
      query: ({ roomId, pollId }) => ({
        url: `/rooms/${roomId}/polls/${pollId}/publish`,
        method: 'POST',
      }),
      async onQueryStarted({ roomId, pollId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const published = data.data;
          dispatch(
            pollsApi.util.upsertQueryData(
              'getPollDetails',
              { roomId, pollId },
              {
                success: true,
                message: data.message,
                data: published,
              },
            ),
          );
          syncPollAcrossRoomLists(dispatch, roomId, published);
        } catch {
          // Caller handles conflict and error feedback.
        }
      },
    }),

    closePoll: builder.mutation<ApiSuccessResponse<Poll>, PollTransitionMutationArg>({
      query: ({ roomId, pollId }) => ({
        url: `/rooms/${roomId}/polls/${pollId}/close`,
        method: 'POST',
      }),
      async onQueryStarted({ roomId, pollId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const closed = data.data;
          dispatch(
            pollsApi.util.upsertQueryData(
              'getPollDetails',
              { roomId, pollId },
              {
                success: true,
                message: data.message,
                data: closed,
              },
            ),
          );
          syncPollAcrossRoomLists(dispatch, roomId, closed);
          dispatch(
            pollsApi.util.updateQueryData('getPollResults', { roomId, pollId }, (draft) => {
              draft.data.status = 'closed';
              draft.data.canViewResults = true;
              draft.data.updatedAt = closed.updatedAt;
            }),
          );
          dispatch(pollsApi.util.invalidateTags([{ type: 'Polls', id: `RESULTS-${pollId}` }]));
        } catch {
          // Caller handles conflict and error feedback.
        }
      },
    }),

    castVote: builder.mutation<ApiSuccessResponse<CastVoteResponseData>, CastVoteMutationArg>({
      query: ({ roomId, pollId, optionId }) => ({
        url: `/rooms/${roomId}/polls/${pollId}/votes`,
        method: 'POST',
        body: { optionId },
      }),
      async onQueryStarted({ roomId, pollId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(
            pollsApi.util.upsertQueryData(
              'getPollResults',
              { roomId, pollId },
              {
                success: true,
                message: data.message,
                data: data.data.results,
              },
            ),
          );
        } catch {
          // Caller form/toast handles conflict and triggers authoritative refetch.
        }
      },
    }),
  }),
});

export const {
  useGetRoomPollsQuery,
  useGetPollDetailsQuery,
  useGetPollResultsQuery,
  useCreatePollMutation,
  useEditDraftPollMutation,
  usePublishPollMutation,
  useClosePollMutation,
  useCastVoteMutation,
} = pollsApi;
