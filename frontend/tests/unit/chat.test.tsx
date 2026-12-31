import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { setAuthenticatedSession } from '@/features/auth/authSlice';
import type { ChatMessage, RoomDetail } from '@/types/api';
import { API_BASE, mockAuthenticatedUser } from '../mocks/handlers';
import { server } from '../setup';

type SocketListener = (...args: unknown[]) => void;

const listeners = new Map<string, Set<SocketListener>>();
let sendAckHandler: ((payload: unknown) => unknown) | null = null;
let editAckHandler: ((payload: unknown) => unknown) | null = null;
let deleteAckHandler: ((payload: unknown) => unknown) | null = null;

const mockSocket = {
  connected: true,
  auth: {} as Record<string, unknown>,
  emitted: [] as Array<{ event: string; payload: unknown }>,
  on(event: string, listener: SocketListener) {
    if (!listeners.has(event)) {
      listeners.set(event, new Set());
    }
    listeners.get(event)!.add(listener);
  },
  off(event: string, listener: SocketListener) {
    listeners.get(event)?.delete(listener);
  },
  emit(event: string, payload: unknown, ack?: (res: unknown) => void) {
    mockSocket.emitted.push({ event, payload });
    if (event === 'room:join' && typeof ack === 'function') {
      ack({ ok: true, roomId: (payload as { roomId: string }).roomId });
      return;
    }
    if (event === 'chat:message:send' && typeof ack === 'function' && sendAckHandler) {
      ack(sendAckHandler(payload));
      return;
    }
    if (event === 'chat:message:edit' && typeof ack === 'function' && editAckHandler) {
      ack(editAckHandler(payload));
      return;
    }
    if (event === 'chat:message:delete' && typeof ack === 'function' && deleteAckHandler) {
      ack(deleteAckHandler(payload));
    }
  },
  connect() {
    mockSocket.connected = true;
  },
  disconnect() {
    mockSocket.connected = false;
  },
  trigger(event: string, payload?: unknown) {
    for (const cb of listeners.get(event) ?? []) {
      cb(payload);
    }
  },
};

vi.mock('@/services/socket/socketClient', () => ({
  getSocketClient: () => mockSocket,
  createSocketClient: () => mockSocket,
  disconnectSocketClient: () => {
    mockSocket.disconnect();
  },
}));

function renderRoomApp(roomId: string) {
  const store = setupStore();
  store.dispatch(
    setAuthenticatedSession({
      user: mockAuthenticatedUser,
      accessToken: 'valid-access-token',
      csrfToken: 'valid-csrf-token',
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [`/rooms/${roomId}`] });
  const view = render(
    <AppProviders store={store}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { store, router, ...view };
}

function makeRoom(id = '507f1f77bcf86cd799439088'): RoomDetail {
  return {
    id,
    name: 'Realtime Chat Room',
    description: 'Group discussion and polls',
    code: 'VX-CHAT88',
    owner: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
    role: 'owner',
    memberCount: 2,
    joinedAt: '2026-12-31T10:00:00.000Z',
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
  };
}

describe('Room Real-Time Chat UI, Pagination, Optimistic Reconciliation & Socket Integration', () => {
  afterEach(() => {
    listeners.clear();
    mockSocket.emitted = [];
    mockSocket.connected = true;
    sendAckHandler = null;
    editAckHandler = null;
    deleteAckHandler = null;
  });

  it('handles loading/error retry, empty state, validation, retry idempotency, deduplicated send, edit/delete, typing, and presence', async () => {
    const user = userEvent.setup();
    const room = makeRoom();
    let failFirstHistory = true;
    let messageFetchCount = 0;

    const otherMessage: ChatMessage = {
      id: '707f1f77bcf86cd799439100',
      roomId: room.id,
      sender: { id: 'user-dana', displayName: 'Dana Member' },
      content: 'Welcome to the room!',
      clientMessageId: 'dana-initial-01',
      deleted: false,
      editedAt: null,
      deletedAt: null,
      createdAt: '2026-12-31T10:01:00.000Z',
      updatedAt: '2026-12-31T10:01:00.000Z',
    };

    server.use(
      http.get(`${API_BASE}/rooms/${room.id}`, () =>
        HttpResponse.json({ success: true, message: 'OK', data: room }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/messages`, () => {
        messageFetchCount += 1;
        if (failFirstHistory) {
          failFirstHistory = false;
          return HttpResponse.json(
            {
              success: false,
              message: 'Chat history temporarily unavailable',
              error: { code: 'SERVICE_UNAVAILABLE' },
            },
            { status: 503 },
          );
        }
        return HttpResponse.json({
          success: true,
          message: 'Messages retrieved successfully',
          data: {
            messages: [],
            pagination: { limit: 30, hasMore: false, nextCursor: null },
          },
        });
      }),
    );

    renderRoomApp(room.id);

    // Error -> retry recovers cleanly to empty state
    expect(
      await screen.findByText(/Unable to load room chat/i, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/i }));
    expect(await screen.findByText(/No messages yet/i)).toBeInTheDocument();
    expect(messageFetchCount).toBe(2);

    // Presence and typing updates exclude current user
    act(() => {
      mockSocket.trigger('chat:presence:update', {
        roomId: room.id,
        onlineCount: 2,
        users: [
          { userId: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
          { userId: 'user-dana', displayName: 'Dana Member' },
        ],
      });
      mockSocket.trigger('chat:typing:update', {
        roomId: room.id,
        typingUsers: [
          { userId: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
          { userId: 'user-dana', displayName: 'Dana Member' },
        ],
      });
    });
    expect(await screen.findByText('2 online')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Participants/i }));
    const participantsList = await screen.findByRole('list', { name: /Online participants/i });
    expect(within(participantsList).getByText('Dana Member')).toBeInTheDocument();
    expect(screen.getByText('Dana Member is typing…')).toBeInTheDocument();

    // Empty message rejected inline
    await user.click(screen.getByRole('button', { name: /^Send$/i }));
    expect(await screen.findByText(/Message cannot be empty/i)).toBeInTheDocument();

    // Failed socket send shows Retry with same clientMessageId
    const sentClientIds: string[] = [];
    let shouldFailSend = true;
    sendAckHandler = (rawPayload) => {
      const p = rawPayload as { content: string; clientMessageId: string };
      sentClientIds.push(p.clientMessageId);
      if (shouldFailSend) {
        return {
          ok: false,
          error: { code: 'SERVICE_UNAVAILABLE', message: 'Temporary socket failure' },
        };
      }
      const created: ChatMessage = {
        id: '707f1f77bcf86cd799439201',
        roomId: room.id,
        sender: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
        content: p.content,
        clientMessageId: p.clientMessageId,
        deleted: false,
        editedAt: null,
        deletedAt: null,
        createdAt: '2026-12-31T10:02:00.000Z',
        updatedAt: '2026-12-31T10:02:00.000Z',
      };
      // Also emit broadcast immediately to test ack + broadcast deduplication
      setTimeout(() => {
        act(() => {
          mockSocket.trigger('chat:message:new', { message: created });
        });
      }, 0);
      return { ok: true, data: created };
    };

    const composer = screen.getByLabelText(/^Message$/i);
    await user.type(composer, 'Retryable message');
    await user.click(screen.getByRole('button', { name: /^Send$/i }));

    expect(await screen.findByRole('button', { name: /^Retry$/i })).toBeInTheDocument();

    shouldFailSend = false;
    await user.click(screen.getByRole('button', { name: /^Retry$/i }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Retry$/i })).not.toBeInTheDocument();
    });
    expect(sentClientIds).toHaveLength(2);
    expect(sentClientIds[0]).toBe(sentClientIds[1]);
    // Appears strictly ONCE (zero duplicates between optimistic/ack/broadcast)
    expect(screen.getAllByText('Retryable message')).toHaveLength(1);

    // Other user's incoming message renders without Edit/Delete controls
    act(() => {
      mockSocket.trigger('chat:message:new', { message: otherMessage });
    });
    const otherItem = await screen.findByTestId(`chat-message-${otherMessage.id}`);
    expect(within(otherItem).queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
    expect(within(otherItem).queryByRole('button', { name: /^Delete$/i })).not.toBeInTheDocument();

    // Edit & Delete own message
    editAckHandler = (rawPayload) => {
      const p = rawPayload as { messageId: string; content: string };
      return {
        ok: true,
        data: {
          id: p.messageId,
          roomId: room.id,
          sender: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
          content: p.content,
          clientMessageId: sentClientIds[0]!,
          deleted: false,
          editedAt: '2026-12-31T10:03:00.000Z',
          deletedAt: null,
          createdAt: '2026-12-31T10:02:00.000Z',
          updatedAt: '2026-12-31T10:03:00.000Z',
        },
      };
    };

    deleteAckHandler = (rawPayload) => {
      const p = rawPayload as { messageId: string };
      return {
        ok: true,
        data: {
          id: p.messageId,
          roomId: room.id,
          sender: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
          content: null,
          clientMessageId: sentClientIds[0]!,
          deleted: true,
          editedAt: '2026-12-31T10:03:00.000Z',
          deletedAt: '2026-12-31T10:04:00.000Z',
          createdAt: '2026-12-31T10:02:00.000Z',
          updatedAt: '2026-12-31T10:04:00.000Z',
        },
      };
    };

    const ownItem = screen.getByTestId('chat-message-707f1f77bcf86cd799439201');
    await user.click(within(ownItem).getByRole('button', { name: /^Edit$/i }));
    const editBox = within(ownItem).getByLabelText(/Edit message content/i);
    await user.clear(editBox);
    await user.type(editBox, 'Edited cleanly!');
    await user.click(within(ownItem).getByRole('button', { name: /Save changes/i }));

    expect(await screen.findByText('Edited cleanly!')).toBeInTheDocument();
    expect(within(ownItem).getByText('(edited)')).toBeInTheDocument();

    await user.click(within(ownItem).getByRole('button', { name: /^Delete$/i }));
    const confirmDialog = await screen.findByRole('dialog', { name: /Delete this message\?/i });
    await user.click(within(confirmDialog).getByRole('button', { name: /Delete message/i }));

    expect(await within(ownItem).findByText('This message was deleted')).toBeInTheDocument();
    expect(screen.queryByText('Edited cleanly!')).not.toBeInTheDocument();
  });

  it('supports cursor pagination, scroll-up unread badge without force-scrolling, and socket reconnect refetch', async () => {
    const user = userEvent.setup();
    const room = makeRoom('507f1f77bcf86cd799439089');
    let fetchCount = 0;

    const latestMsg: ChatMessage = {
      id: '707f1f77bcf86cd799439302',
      roomId: room.id,
      sender: { id: 'user-dana', displayName: 'Dana Member' },
      content: 'Latest message',
      clientMessageId: 'dana-latest-01',
      deleted: false,
      editedAt: null,
      deletedAt: null,
      createdAt: '2026-12-31T10:10:00.000Z',
      updatedAt: '2026-12-31T10:10:00.000Z',
    };

    const olderMsg: ChatMessage = {
      id: '707f1f77bcf86cd799439301',
      roomId: room.id,
      sender: { id: 'user-dana', displayName: 'Dana Member' },
      content: 'Older archived message',
      clientMessageId: 'dana-older-01',
      deleted: false,
      editedAt: null,
      deletedAt: null,
      createdAt: '2026-12-31T09:50:00.000Z',
      updatedAt: '2026-12-31T09:50:00.000Z',
    };

    server.use(
      http.get(`${API_BASE}/rooms/${room.id}`, () =>
        HttpResponse.json({ success: true, message: 'OK', data: room }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/messages`, ({ request }) => {
        fetchCount += 1;
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (cursor === 'cursor-older-1') {
          return HttpResponse.json({
            success: true,
            message: 'OK',
            data: {
              messages: [olderMsg],
              pagination: { limit: 30, hasMore: false, nextCursor: null },
            },
          });
        }
        return HttpResponse.json({
          success: true,
          message: 'OK',
          data: {
            messages: [latestMsg],
            pagination: { limit: 30, hasMore: true, nextCursor: 'cursor-older-1' },
          },
        });
      }),
    );

    renderRoomApp(room.id);

    expect(await screen.findByText('Latest message', {}, { timeout: 5000 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Load older messages/i }));
    expect(await screen.findByText('Older archived message')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Load older messages/i })).not.toBeInTheDocument();

    // Simulate user scrolled up reading history -> incoming message triggers Jump to latest badge
    const scrollBox = screen.getByLabelText(/Room chat messages/i);
    Object.defineProperty(scrollBox, 'scrollHeight', { value: 800, configurable: true });
    Object.defineProperty(scrollBox, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scrollBox, 'scrollTop', { value: 0, writable: true, configurable: true });
    fireEvent.scroll(scrollBox);

    act(() => {
      mockSocket.trigger('chat:message:new', {
        message: {
          ...latestMsg,
          id: '707f1f77bcf86cd799439303',
          content: 'Arrived while scrolled up',
          clientMessageId: 'dana-latest-02',
          createdAt: '2026-12-31T10:11:00.000Z',
          updatedAt: '2026-12-31T10:11:00.000Z',
        },
      });
    });

    expect(
      await screen.findByRole('button', { name: /Jump to latest \(1 new\)/i }),
    ).toBeInTheDocument();

    // Socket disconnect & reconnect refetches authoritative messages
    const fetchesBeforeReconnect = fetchCount;
    act(() => {
      mockSocket.trigger('disconnect');
      mockSocket.trigger('connect');
    });
    await waitFor(() => {
      expect(fetchCount).toBeGreaterThan(fetchesBeforeReconnect);
    });
  });
});
