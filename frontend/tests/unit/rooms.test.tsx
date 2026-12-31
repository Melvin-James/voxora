import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { setAuthenticatedSession } from '@/features/auth/authSlice';
import type { RoomDetail } from '@/types/api';
import { API_BASE, mockAuthenticatedUser } from '../mocks/handlers';
import { server } from '../setup';

function renderAuthenticatedApp(initialEntries: string[]) {
  const store = setupStore();
  store.dispatch(
    setAuthenticatedSession({
      user: mockAuthenticatedUser,
      accessToken: 'valid-access-token',
      csrfToken: 'valid-csrf-token',
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries });

  const view = render(
    <AppProviders store={store}>
      <RouterProvider router={router} />
    </AppProviders>,
  );

  return { store, router, ...view };
}

function makeRoomDetail(overrides: Partial<RoomDetail> = {}): RoomDetail {
  return {
    id: '507f1f77bcf86cd799439011',
    name: 'Engineering Weekly',
    description: 'Live Q&A and voting',
    code: 'VX-7K9P2M',
    owner: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
    role: 'owner',
    memberCount: 1,
    joinedAt: '2026-12-31T10:00:00.000Z',
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
    ...overrides,
  };
}

describe('Room Management UI, Validation, Cache & Accessibility', () => {
  it('renders loading, error with retry recovery, empty state, room creation validation, clipboard copy, and seeded detail cache without refetch', async () => {
    const user = userEvent.setup();
    let getRoomsCalls = 0;
    let getRoomDetailCalls = 0;
    let shouldFailInitialLoad = true;
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    const createdRoom = makeRoomDetail({
      id: '507f1f77bcf86cd799439099',
      name: 'Product Roadmap',
      description: 'Priorities and polls',
      code: 'VX-9Q4W8R',
    });

    server.use(
      http.get(`${API_BASE}/rooms`, async () => {
        getRoomsCalls += 1;
        if (shouldFailInitialLoad) {
          shouldFailInitialLoad = false;
          return HttpResponse.json(
            {
              success: false,
              message: 'Service temporarily unavailable',
              error: { code: 'SERVICE_UNAVAILABLE' },
            },
            { status: 503 },
          );
        }
        return HttpResponse.json({
          success: true,
          message: 'Rooms retrieved successfully',
          data: { rooms: [] },
        });
      }),
      http.post(`${API_BASE}/rooms`, () => {
        return HttpResponse.json(
          {
            success: true,
            message: 'Room created successfully',
            data: createdRoom,
          },
          { status: 201 },
        );
      }),
      http.get(`${API_BASE}/rooms/${createdRoom.id}`, () => {
        getRoomDetailCalls += 1;
        return HttpResponse.json({
          success: true,
          message: 'Room details retrieved successfully',
          data: createdRoom,
        });
      }),
    );

    renderAuthenticatedApp(['/rooms']);

    // Error state -> Retry recovers to empty state
    expect(await screen.findByText(/Unable to load rooms/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/i }));
    expect(await screen.findByRole('heading', { name: /No rooms yet/i })).toBeInTheDocument();
    expect(getRoomsCalls).toBe(2);

    // Open accessible Create Room dialog and verify inline validation
    await user.click(screen.getByRole('button', { name: /Create your first room/i }));
    const createDialog = await screen.findByRole('dialog', { name: /Create a room/i });

    await user.click(within(createDialog).getByRole('button', { name: /^Create room$/i }));
    expect(
      await within(createDialog).findByText(/Room name must be at least 2 characters/i),
    ).toBeInTheDocument();

    // Submit valid room details -> displays generated code & supports clipboard copy
    await user.type(within(createDialog).getByLabelText(/Room name/i), 'Product Roadmap');
    await user.type(within(createDialog).getByLabelText(/Description/i), 'Priorities and polls');
    await user.click(within(createDialog).getByRole('button', { name: /^Create room$/i }));

    expect(await within(createDialog).findByText('VX-9Q4W8R')).toBeInTheDocument();
    await user.click(within(createDialog).getByRole('button', { name: /Copy code/i }));
    expect(writeTextSpy).toHaveBeenCalledWith('VX-9Q4W8R');

    await user.click(within(createDialog).getByRole('button', { name: /Copy invite link/i }));
    expect(writeTextSpy).toHaveBeenCalledWith(
      expect.stringContaining('/rooms/join?code=VX-9Q4W8R'),
    );

    // Navigate to created room -> served directly from RTK Query seeded cache (0 extra GET detail calls)
    await user.click(within(createDialog).getByRole('button', { name: /Open room/i }));
    expect(await screen.findByRole('heading', { name: 'Product Roadmap' })).toBeInTheDocument();
    expect(screen.getByText('Priorities and polls')).toBeInTheDocument();
    expect(getRoomDetailCalls).toBe(0);
  });

  it('handles join validation, invalid code, already-member idempotency, deep-link prefill, owner restriction, and member leave confirmation', async () => {
    const user = userEvent.setup();

    const ownedRoom = makeRoomDetail({
      id: '507f1f77bcf86cd799439021',
      name: 'Owned Space',
      code: 'VX-OWN222',
      role: 'owner',
      memberCount: 2,
    });

    const joinedRoom = makeRoomDetail({
      id: '507f1f77bcf86cd799439022',
      name: 'Joined Space',
      code: 'VX-JOIN33',
      owner: { id: 'owner-other', displayName: 'Dana Host' },
      role: 'member',
      memberCount: 4,
    });

    let leftCalls = 0;

    server.use(
      http.get(`${API_BASE}/rooms`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Rooms retrieved successfully',
          data: { rooms: [ownedRoom] },
        });
      }),
      http.post(`${API_BASE}/rooms/join`, async ({ request }) => {
        const body = (await request.json()) as { code: string };
        if (body.code === 'VX-BAD999') {
          return HttpResponse.json(
            {
              success: false,
              message: 'Room not found. Check the joining code and try again.',
              error: { code: 'ROOM_NOT_FOUND' },
            },
            { status: 404 },
          );
        }
        if (body.code === 'VX-OWN222') {
          return HttpResponse.json({
            success: true,
            message: 'You are already a member of this room',
            data: { room: ownedRoom, alreadyMember: true },
          });
        }
        return HttpResponse.json(
          {
            success: true,
            message: 'Joined room successfully',
            data: { room: joinedRoom, alreadyMember: false },
          },
          { status: 201 },
        );
      }),
      http.delete(`${API_BASE}/rooms/${joinedRoom.id}/membership/me`, () => {
        leftCalls += 1;
        return HttpResponse.json({
          success: true,
          message: 'Left room successfully',
          data: { roomId: joinedRoom.id, left: true, deletedRoom: false },
        });
      }),
    );

    // 1. Deep-link /rooms/join?code=vxbad999 prefills normalized code and displays 404 inline
    renderAuthenticatedApp(['/rooms/join?code=vxbad999']);
    const codeInput = await screen.findByLabelText(/Room code/i);
    expect(codeInput).toHaveValue('VX-BAD999');

    await user.click(screen.getByRole('button', { name: /^Join room$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Room not found/i);

    // Invalid local format rejected cleanly before API request
    await user.clear(codeInput);
    await user.type(codeInput, 'short');
    await user.click(screen.getByRole('button', { name: /^Join room$/i }));
    expect(await screen.findByText(/Enter a valid room code/i)).toBeInTheDocument();

    // Already-member response informs user and navigates to room where owner restriction blocks leaving
    await user.clear(codeInput);
    await user.type(codeInput, 'vxown222');
    await user.click(screen.getByRole('button', { name: /^Join room$/i }));

    expect(await screen.findByRole('heading', { name: 'Owned Space' })).toBeInTheDocument();
    expect(
      await screen.findByText(/You are already a member of "Owned Space"/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Owners cannot leave while other members remain in the room/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Leave room$/i })).toBeDisabled();

    // Return to My Rooms, open Join dialog, join Joined Space -> confirm leave -> redirects back to /rooms without left room
    await user.click(screen.getByRole('link', { name: /Back to My Rooms/i }));
    expect(await screen.findByRole('heading', { name: /Owned Rooms \(1\)/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Join with code/i }));
    const joinDialog = await screen.findByRole('dialog', { name: /Join a room/i });
    const modalCodeInput = within(joinDialog).getByLabelText(/Room code/i);
    await user.type(modalCodeInput, 'vxjoin33');
    await user.click(within(joinDialog).getByRole('button', { name: /^Join room$/i }));

    expect(await screen.findByRole('heading', { name: /Room Information/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Joined Space' })).toBeInTheDocument();
    expect(screen.getByText('Dana Host')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: /^Leave room$/i }));
    expect(await screen.findByRole('dialog', { name: /Leave this room\?/i })).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /^Leave room$/i }).pop()!);
    await waitFor(() => {
      expect(leftCalls).toBe(1);
    });

    expect(await screen.findByRole('heading', { name: /My Rooms/i })).toBeInTheDocument();
    expect(screen.queryByText('Joined Space')).not.toBeInTheDocument();
  });
});
