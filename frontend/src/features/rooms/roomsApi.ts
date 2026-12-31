import { baseApi } from '@/services/api/baseApi';
import type {
  ApiSuccessResponse,
  JoinRoomResponseData,
  LeaveRoomResponseData,
  ListMyRoomsResponseData,
  RoomDetail,
  RoomSummary,
} from '@/types/api';

export interface CreateRoomMutationBody {
  name: string;
  description?: string | null;
}

export interface JoinRoomMutationBody {
  code: string;
}

function toRoomSummary(room: RoomDetail): RoomSummary {
  return {
    id: room.id,
    name: room.name,
    description: room.description,
    code: room.code,
    owner: room.owner,
    role: room.role,
    memberCount: room.memberCount,
    joinedAt: room.joinedAt,
    createdAt: room.createdAt,
  };
}

export const roomsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getMyRooms: builder.query<ApiSuccessResponse<ListMyRoomsResponseData>, void>({
      query: () => '/rooms',
      providesTags: (result) => [
        { type: 'Rooms', id: 'LIST' },
        ...(result?.data.rooms ?? []).map((room) => ({ type: 'Rooms' as const, id: room.id })),
      ],
    }),

    getRoomDetails: builder.query<ApiSuccessResponse<RoomDetail>, string>({
      query: (roomId) => `/rooms/${roomId}`,
      providesTags: (_result, _error, roomId) => [{ type: 'Rooms', id: roomId }],
    }),

    createRoom: builder.mutation<ApiSuccessResponse<RoomDetail>, CreateRoomMutationBody>({
      query: (body) => ({
        url: '/rooms',
        method: 'POST',
        body,
      }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const room = data.data;
          dispatch(
            roomsApi.util.upsertQueryData('getRoomDetails', room.id, {
              success: true,
              message: data.message,
              data: room,
            }),
          );
          dispatch(
            roomsApi.util.updateQueryData('getMyRooms', undefined, (draft) => {
              const summary = toRoomSummary(room);
              const existingIndex = draft.data.rooms.findIndex((item) => item.id === room.id);
              if (existingIndex === -1) {
                draft.data.rooms.unshift(summary);
              } else {
                draft.data.rooms[existingIndex] = summary;
              }
            }),
          );
        } catch {
          // Handled by caller form error handler.
        }
      },
    }),

    joinRoom: builder.mutation<ApiSuccessResponse<JoinRoomResponseData>, JoinRoomMutationBody>({
      query: (body) => ({
        url: '/rooms/join',
        method: 'POST',
        body,
      }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const { room } = data.data;
          dispatch(
            roomsApi.util.upsertQueryData('getRoomDetails', room.id, {
              success: true,
              message: data.message,
              data: room,
            }),
          );
          dispatch(
            roomsApi.util.updateQueryData('getMyRooms', undefined, (draft) => {
              const summary = toRoomSummary(room);
              const existingIndex = draft.data.rooms.findIndex((item) => item.id === room.id);
              if (existingIndex === -1) {
                draft.data.rooms.unshift(summary);
              } else {
                draft.data.rooms[existingIndex] = summary;
              }
            }),
          );
        } catch {
          // Handled by caller form error handler.
        }
      },
    }),

    leaveRoom: builder.mutation<ApiSuccessResponse<LeaveRoomResponseData>, string>({
      query: (roomId) => ({
        url: `/rooms/${roomId}/membership/me`,
        method: 'DELETE',
      }),
      async onQueryStarted(roomId, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
          dispatch(
            roomsApi.util.updateQueryData('getMyRooms', undefined, (draft) => {
              draft.data.rooms = draft.data.rooms.filter((room) => room.id !== roomId);
            }),
          );
        } catch {
          // Handled by caller error notification.
        }
      },
    }),
  }),
});

export const {
  useGetMyRoomsQuery,
  useGetRoomDetailsQuery,
  useCreateRoomMutation,
  useJoinRoomMutation,
  useLeaveRoomMutation,
} = roomsApi;
