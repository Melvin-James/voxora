import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError, ValidationError } from '../../src/common/errors/AppError.js';
import {
  getValidatedRequest,
  validateRequest,
} from '../../src/common/validation/validateRequest.js';

function createMockResponse(): Response {
  return {
    locals: {},
  } as unknown as Response;
}

describe('validateRequest middleware (unit)', () => {
  it('parses params, query, and body into res.locals.validated without mutating req.query', async () => {
    const middleware = validateRequest({
      params: z.strictObject({ roomId: z.string().min(3) }),
      query: z.strictObject({ limit: z.coerce.number().int().min(1).max(50).default(20) }),
      body: z.strictObject({ title: z.string().trim().min(1) }),
    });

    const rawQuery = { limit: '15' };
    const req = {
      params: { roomId: 'room-123' },
      query: rawQuery,
      body: { title: '  Demo Poll  ' },
    } as unknown as Request;
    const res = createMockResponse();
    const next = vi.fn() as unknown as NextFunction;

    await middleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
    expect(req.query).toBe(rawQuery);
    expect(getValidatedRequest(res)).toEqual({
      params: { roomId: 'room-123' },
      query: { limit: 15 },
      body: { title: 'Demo Poll' },
    });
  });

  it('forwards ValidationError with structured location details on invalid inputs', async () => {
    const middleware = validateRequest({
      params: z.strictObject({ id: z.string().uuid() }),
      body: z.strictObject({ count: z.number().int().positive() }),
    });

    const req = {
      params: { id: 'not-a-uuid' },
      query: {},
      body: { count: -1, extraField: true },
    } as unknown as Request;
    const res = createMockResponse();
    const next = vi.fn();

    await middleware(req, res, next as unknown as NextFunction);

    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ location: 'params', path: 'id' }),
        expect.objectContaining({ location: 'body', path: 'count' }),
        expect.objectContaining({ location: 'body', path: '_root' }),
      ]),
    );
  });

  it('throws non-operational AppError if getValidatedRequest is called without middleware', () => {
    const res = createMockResponse();
    expect(() => getValidatedRequest(res)).toThrow(AppError);
  });
});
