import { useAppSelector } from '@/app/store/hooks';
import type { SocketConnectionStatus } from '@/services/socket/socketEvents';

export function useSocketStatus(): SocketConnectionStatus {
  return useAppSelector((state) => state.ui.socketStatus);
}
