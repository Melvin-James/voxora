import { http, HttpResponse } from 'msw';

export const API_BASE = 'http://localhost:4000/api/v1';

export const mockAuthenticatedUser = {
  id: 'user-123',
  email: 'alex@example.com',
  displayName: 'Alex Rivera',
  emailVerified: true,
  status: 'active' as const,
  createdAt: '2026-12-30T00:00:00.000Z',
};

export const handlers = [
  http.get(`${API_BASE}/health`, () => {
    return HttpResponse.json({
      success: true,
      message: 'Service is healthy',
      data: {
        status: 'ok',
        service: 'voxora-backend',
        environment: 'test',
        uptimeSeconds: 1,
        timestamp: '2026-12-29T00:00:00.000Z',
      },
    });
  }),

  http.get(`${API_BASE}/auth/csrf`, () => {
    return HttpResponse.json({
      success: true,
      message: 'CSRF token issued',
      data: {
        csrfToken: 'msw-csrf-token',
      },
    });
  }),

  http.post(`${API_BASE}/auth/refresh`, () => {
    return HttpResponse.json(
      {
        success: false,
        message: 'Refresh session is missing',
        error: {
          code: 'TOKEN_INVALID',
        },
      },
      { status: 401 },
    );
  }),

  http.get(`${API_BASE}/rooms/:roomId/polls`, () => {
    return HttpResponse.json({
      success: true,
      message: 'Polls retrieved successfully',
      data: {
        polls: [],
        pagination: {
          limit: 20,
          hasMore: false,
          nextCursor: null,
        },
      },
    });
  }),

  http.get(`${API_BASE}/rooms/:roomId/polls/:pollId/results`, ({ params }) => {
    return HttpResponse.json({
      success: true,
      message: 'Poll results retrieved successfully',
      data: {
        pollId: String(params.pollId),
        roomId: String(params.roomId),
        status: 'active',
        canViewResults: false,
        hasVoted: false,
        selectedOptionId: null,
        resultVersion: null,
        totalVotes: null,
        options: [],
        updatedAt: '2026-12-31T12:00:00.000Z',
      },
    });
  }),

  http.get(`${API_BASE}/rooms/:roomId/messages`, () => {
    return HttpResponse.json({
      success: true,
      message: 'Messages retrieved successfully',
      data: {
        messages: [],
        pagination: {
          limit: 30,
          hasMore: false,
          nextCursor: null,
        },
      },
    });
  }),
];
