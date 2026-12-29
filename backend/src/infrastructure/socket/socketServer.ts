import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import type { AppLogger } from '../logger/logger.js';
import {
  SOCKET_LIFECYCLE_EVENTS,
  type ClientToServerEvents,
  type InterServerEvents,
  type ServerToClientEvents,
  type SocketData,
} from './socketEvents.js';

export type VoxoraSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export interface SocketServerOptions {
  corsOrigins: string[];
  logger: AppLogger;
}

export function createSocketServer(
  httpServer: HttpServer,
  options: SocketServerOptions,
): VoxoraSocketServer {
  const io: VoxoraSocketServer = new SocketIOServer(httpServer, {
    cors: {
      origin: options.corsOrigins,
      credentials: true,
    },
  });

  // Handshake middleware boundary: authentication and origin enforcement
  // will be registered here before real-time feature namespaces/events are added.
  io.use((socket, next) => {
    socket.data.requestId = socket.id;
    next();
  });

  io.on(SOCKET_LIFECYCLE_EVENTS.CONNECTION, (socket) => {
    options.logger.info({ socketId: socket.id }, 'Socket client connected');

    socket.on(SOCKET_LIFECYCLE_EVENTS.ERROR, (error) => {
      options.logger.error({ socketId: socket.id, err: error }, 'Socket client error');
    });

    socket.on(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, (reason) => {
      options.logger.info({ socketId: socket.id, reason }, 'Socket client disconnected');
    });
  });

  return io;
}
