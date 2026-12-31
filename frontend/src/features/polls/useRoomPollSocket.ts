import { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '@/app/store/hooks';
import { pollsApi, syncClosedPollStatusAcrossRoomLists } from '@/features/polls/pollsApi';
import { getSocketClient } from '@/services/socket/socketClient';
import {
  SOCKET_POLL_EVENTS,
  type SocketPollResultsUpdatedPayload,
} from '@/services/socket/socketEvents';

export interface UseRoomPollSocketOptions {
  roomId: string | undefined;
  enabled: boolean;
}

export function useRoomPollSocket({ roomId, enabled }: UseRoomPollSocketOptions): void {
  const dispatch = useAppDispatch();
  const authStatus = useAppSelector((state) => state.auth.status);
  const accessToken = useAppSelector((state) => state.auth.accessToken);

  useEffect(() => {
    if (!enabled || !roomId || authStatus !== 'authenticated' || !accessToken) {
      return;
    }

    const socket = getSocketClient();

    const handleResultsUpdated = (payload: SocketPollResultsUpdatedPayload) => {
      if (payload.roomId !== roomId) {
        return;
      }

      let needsAuthoritativeRefetch = false;

      dispatch(
        pollsApi.util.updateQueryData(
          'getPollResults',
          { roomId, pollId: payload.pollId },
          (draft) => {
            const existingVersion = draft.data.resultVersion ?? -1;
            const isCloseTransition =
              draft.data.status !== 'closed' &&
              payload.status === 'closed' &&
              payload.resultVersion >= existingVersion;

            // Never leak live active aggregate counts into a viewer cache that does not yet have
            // entitlement recorded locally; trigger an authoritative GET /results check instead.
            if (!draft.data.canViewResults && payload.status !== 'closed') {
              needsAuthoritativeRefetch = true;
              return;
            }

            if (payload.resultVersion <= existingVersion && !isCloseTransition) {
              return;
            }

            draft.data.status = payload.status;
            draft.data.canViewResults = true;
            draft.data.resultVersion = payload.resultVersion;
            draft.data.totalVotes = payload.totalVotes;
            draft.data.options = payload.options;
            draft.data.updatedAt = payload.updatedAt;
          },
        ),
      );

      if (payload.status === 'closed') {
        syncClosedPollStatusAcrossRoomLists(dispatch, roomId, payload.pollId, payload.updatedAt);
      }

      if (needsAuthoritativeRefetch) {
        dispatch(
          pollsApi.util.invalidateTags([{ type: 'Polls', id: `RESULTS-${payload.pollId}` }]),
        );
      }
    };

    socket.on(SOCKET_POLL_EVENTS.RESULTS_UPDATED, handleResultsUpdated);

    return () => {
      socket.off(SOCKET_POLL_EVENTS.RESULTS_UPDATED, handleResultsUpdated);
    };
  }, [accessToken, authStatus, dispatch, enabled, roomId]);
}
