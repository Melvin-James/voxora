import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import toast from 'react-hot-toast';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { setupServer } from 'msw/node';
import { disconnectSocketClient } from '@/services/socket/socketClient';
import { handlers } from './mocks/handlers';

if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

export const server = setupServer(...handlers);

beforeAll(() => {
  server.listen({
    onUnhandledFrame({ frame, defaults }) {
      if (frame.protocol === 'websocket') {
        return;
      }
      defaults.error();
    },
  });
});

afterEach(() => {
  cleanup();
  toast.remove();
  disconnectSocketClient();
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
