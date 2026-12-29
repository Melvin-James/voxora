import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pinoHttp } from 'pino-http';
import type { AppLogger } from '../infrastructure/logger/logger.js';

export function createRequestLogger(logger: AppLogger) {
  return pinoHttp({
    logger,
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
      const existingId = req.headers['x-request-id'];
      const requestId =
        typeof existingId === 'string' && existingId.trim().length > 0 ? existingId : randomUUID();
      res.setHeader('x-request-id', requestId);
      return requestId;
    },
  });
}
