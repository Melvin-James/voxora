import { http, HttpResponse } from 'msw/http';

export const handlers = [
  http.get('http://localhost:4000/api/v1/health', () => {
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
];
