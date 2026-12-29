import { io, type Socket } from 'socket.io-client';
import { env } from '@/app/config/env';
import type { ClientToServerEvents, ServerToClientEvents } from './socketEvents';

export type VoxoraSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socketInstance: VoxoraSocket | null = null;

export function createSocketClient(url: string = env.socketUrl): VoxoraSocket {
  return io(url, {
    autoConnect: false,
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });
}

export function getSocketClient(): VoxoraSocket {
  if (!socketInstance) {
    socketInstance = createSocketClient();
  }
  return socketInstance;
}

export function disconnectSocketClient(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}
