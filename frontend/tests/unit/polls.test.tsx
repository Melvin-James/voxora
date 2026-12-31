import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { setAuthenticatedSession } from '@/features/auth/authSlice';
import type { Poll, RoomDetail } from '@/types/api';
import { API_BASE, mockAuthenticatedUser } from '../mocks/handlers';
import { server } from '../setup';

function renderRoomDetailApp(roomId: string) {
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

function makeRoom(overrides: Partial<RoomDetail> = {}): RoomDetail {
  return {
    id: '507f1f77bcf86cd799439011',
    name: 'Product Townhall',
    description: 'Live roadmap discussions',
    code: 'VX-POLL99',
    owner: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
    role: 'owner',
    memberCount: 2,
    joinedAt: '2026-12-31T10:00:00.000Z',
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
    ...overrides,
  };
}

describe('Poll Management UI, Validation, Lifecycle & RTK Query Cache', () => {
  it('supports error recovery, empty state, validation, dynamic options, draft edit ID preservation, publish, and close without refetching', async () => {
    const user = userEvent.setup();
    const room = makeRoom();

    let pollListRequests = 0;
    let roomDetailRequests = 0;
    let shouldFailFirstList = true;
    let createRequests = 0;
    let lastPatchBody: Record<string, unknown> | null = null;

    const draftPoll: Poll = {
      id: '607f1f77bcf86cd799439001',
      roomId: room.id,
      question: 'Which SDK should we prioritize?',
      options: [
        { id: '607f1f77bcf86cd799439101', text: 'TypeScript SDK' },
        { id: '607f1f77bcf86cd799439102', text: 'Python SDK' },
      ],
      status: 'draft',
      createdBy: { id: mockAuthenticatedUser.id, displayName: mockAuthenticatedUser.displayName },
      publishedAt: null,
      closedAt: null,
      createdAt: '2026-12-31T11:00:00.000Z',
      updatedAt: '2026-12-31T11:00:00.000Z',
    };

    server.use(
      http.get(`${API_BASE}/rooms/${room.id}`, () => {
        roomDetailRequests += 1;
        return HttpResponse.json({
          success: true,
          message: 'Room details retrieved successfully',
          data: room,
        });
      }),
      http.get(`${API_BASE}/rooms/${room.id}/polls`, async () => {
        pollListRequests += 1;
        if (shouldFailFirstList) {
          shouldFailFirstList = false;
          return HttpResponse.json(
            {
              success: false,
              message: 'Failed to load room polls',
              error: { code: 'SERVICE_UNAVAILABLE' },
            },
            { status: 503 },
          );
        }
        return HttpResponse.json({
          success: true,
          message: 'Polls retrieved successfully',
          data: {
            polls: [],
            pagination: { limit: 20, hasMore: false, nextCursor: null },
          },
        });
      }),
      http.post(`${API_BASE}/rooms/${room.id}/polls`, async () => {
        createRequests += 1;
        return HttpResponse.json(
          {
            success: true,
            message: 'Poll draft created successfully',
            data: draftPoll,
          },
          { status: 201 },
        );
      }),
      http.patch(`${API_BASE}/rooms/${room.id}/polls/${draftPoll.id}`, async ({ request }) => {
        lastPatchBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          success: true,
          message: 'Poll draft updated successfully',
          data: {
            ...draftPoll,
            question: 'Which official SDK should launch first?',
            options: [
              { id: '607f1f77bcf86cd799439101', text: 'TypeScript SDK' },
              { id: '607f1f77bcf86cd799439103', text: 'Go SDK' },
            ],
            updatedAt: '2026-12-31T11:05:00.000Z',
          },
        });
      }),
      http.post(`${API_BASE}/rooms/${room.id}/polls/${draftPoll.id}/publish`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Poll published successfully',
          data: {
            ...draftPoll,
            question: 'Which official SDK should launch first?',
            options: [
              { id: '607f1f77bcf86cd799439101', text: 'TypeScript SDK' },
              { id: '607f1f77bcf86cd799439103', text: 'Go SDK' },
            ],
            status: 'active',
            publishedAt: '2026-12-31T11:10:00.000Z',
            updatedAt: '2026-12-31T11:10:00.000Z',
          },
        });
      }),
      http.post(`${API_BASE}/rooms/${room.id}/polls/${draftPoll.id}/close`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Poll closed successfully',
          data: {
            ...draftPoll,
            question: 'Which official SDK should launch first?',
            options: [
              { id: '607f1f77bcf86cd799439101', text: 'TypeScript SDK' },
              { id: '607f1f77bcf86cd799439103', text: 'Go SDK' },
            ],
            status: 'closed',
            publishedAt: '2026-12-31T11:10:00.000Z',
            closedAt: '2026-12-31T11:20:00.000Z',
            updatedAt: '2026-12-31T11:20:00.000Z',
          },
        });
      }),
    );

    renderRoomDetailApp(room.id);

    // Error state -> retry recovers to owner empty state
    expect(
      await screen.findByText(/Unable to load room polls/i, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/i }));
    expect(
      await screen.findByRole('heading', { name: /No polls in this room yet/i }),
    ).toBeInTheDocument();
    expect(pollListRequests).toBe(2);

    // Open Create poll dialog and test dynamic option add/remove & validation
    await user.click(screen.getByRole('button', { name: /Create your first poll/i }));
    const createDialog = await screen.findByRole('dialog', { name: /Create poll/i });

    expect(within(createDialog).getByRole('button', { name: /Remove option 1/i })).toBeDisabled();

    // Add option 3, then test duplicate validation, then remove option 3
    await user.click(within(createDialog).getByRole('button', { name: /Add option/i }));
    expect(within(createDialog).getByLabelText(/^Option 3/i)).toBeInTheDocument();
    expect(within(createDialog).getByRole('button', { name: /Remove option 1/i })).toBeEnabled();

    await user.type(
      within(createDialog).getByLabelText(/Question/i),
      'Which SDK should we prioritize?',
    );
    await user.type(within(createDialog).getByLabelText(/^Option 1/i), 'TypeScript SDK');
    await user.type(within(createDialog).getByLabelText(/^Option 2/i), 'typescript sdk');
    await user.type(within(createDialog).getByLabelText(/^Option 3/i), 'Python SDK');
    await user.click(within(createDialog).getByRole('button', { name: /^Create draft$/i }));

    expect(
      await within(createDialog).findByText(/Duplicate options are not allowed/i),
    ).toBeInTheDocument();
    expect(createRequests).toBe(0);

    // Fix duplicate and remove 3rd option cleanly
    await user.clear(within(createDialog).getByLabelText(/^Option 2/i));
    await user.type(within(createDialog).getByLabelText(/^Option 2/i), 'Python SDK');
    await user.click(within(createDialog).getByRole('button', { name: /Remove option 3/i }));
    expect(within(createDialog).queryByLabelText(/^Option 3/i)).not.toBeInTheDocument();

    await user.click(within(createDialog).getByRole('button', { name: /^Create draft$/i }));
    expect(
      await screen.findByRole('heading', { name: 'Which SDK should we prioritize?' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Poll draft created\./i)).toBeInTheDocument();
    expect(createRequests).toBe(1);

    // Verify RTK Query updated cache in place without extra GET /polls or GET /rooms refetches
    expect(pollListRequests).toBe(2);
    expect(roomDetailRequests).toBe(1);

    // Open Edit draft dialog -> test unsaved-changes confirmation guard -> edit preserving first option ID
    await user.click(screen.getByRole('button', { name: /Edit draft/i }));
    const editDialog = await screen.findByRole('dialog', { name: /Edit draft poll/i });

    await user.clear(within(editDialog).getByLabelText(/Question/i));
    await user.type(within(editDialog).getByLabelText(/Question/i), 'Accidental change');
    await user.click(within(editDialog).getByRole('button', { name: /Cancel/i }));
    const discardConfirm = await screen.findByRole('dialog', { name: /Discard draft changes\?/i });
    await user.click(within(discardConfirm).getByRole('button', { name: /Keep editing/i }));

    await user.clear(within(editDialog).getByLabelText(/Question/i));
    await user.type(
      within(editDialog).getByLabelText(/Question/i),
      'Which official SDK should launch first?',
    );
    // Replace option 2 via Add option + Remove option 2 so new option has no optionId while option 1 preserves its ID
    await user.click(within(editDialog).getByRole('button', { name: /Add option/i }));
    await user.type(within(editDialog).getByLabelText(/^Option 3/i), 'Go SDK');
    await user.click(within(editDialog).getByRole('button', { name: /Remove option 2/i }));
    await user.click(within(editDialog).getByRole('button', { name: /Save changes/i }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Which official SDK should launch first?' }),
      ).toBeInTheDocument();
    });
    expect(lastPatchBody).toEqual({
      question: 'Which official SDK should launch first?',
      options: [{ id: '607f1f77bcf86cd799439101', text: 'TypeScript SDK' }, { text: 'Go SDK' }],
    });

    // Publish poll via confirmation dialog -> badge becomes Active, edit button disappears
    await user.click(screen.getByRole('button', { name: /^Publish poll$/i }));
    const publishConfirm = await screen.findByRole('dialog', { name: /Publish this poll\?/i });
    await user.click(within(publishConfirm).getByRole('button', { name: /^Publish poll$/i }));

    expect(await screen.findByText(/Poll is now active\./i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit draft/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Close poll$/i })).toBeInTheDocument();

    // Close active poll via confirmation dialog -> badge becomes Closed, Close button disappears
    await user.click(screen.getByRole('button', { name: /^Close poll$/i }));
    const closeConfirm = await screen.findByRole('dialog', { name: /Close this active poll\?/i });
    await user.click(within(closeConfirm).getByRole('button', { name: /^Close poll$/i }));

    expect(await screen.findByText(/Poll has been closed\./i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Close poll$/i })).not.toBeInTheDocument();
    expect(pollListRequests).toBe(2);
    expect(roomDetailRequests).toBe(1);
  });

  it('renders read-only polls for non-owner room members without management actions or voting placeholders', async () => {
    const user = userEvent.setup();
    const room = makeRoom({
      id: '507f1f77bcf86cd799439022',
      role: 'member',
      owner: { id: 'owner-other', displayName: 'Dana Host' },
    });

    const activePoll: Poll = {
      id: '607f1f77bcf86cd799439011',
      roomId: room.id,
      question: 'Preferred retro format?',
      options: [
        { id: '607f1f77bcf86cd799439201', text: 'Start / Stop / Continue' },
        { id: '607f1f77bcf86cd799439202', text: '4Ls' },
      ],
      status: 'active',
      createdBy: { id: 'owner-other', displayName: 'Dana Host' },
      publishedAt: '2026-12-31T10:15:00.000Z',
      closedAt: null,
      createdAt: '2026-12-31T10:00:00.000Z',
      updatedAt: '2026-12-31T10:15:00.000Z',
    };

    server.use(
      http.get(`${API_BASE}/rooms/${room.id}`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Room details retrieved successfully',
          data: room,
        });
      }),
      http.get(`${API_BASE}/rooms/${room.id}/polls`, ({ request }) => {
        const url = new URL(request.url);
        const status = url.searchParams.get('status');
        const polls = !status || status === 'active' ? [activePoll] : [];
        return HttpResponse.json({
          success: true,
          message: 'Polls retrieved successfully',
          data: {
            polls,
            pagination: { limit: 20, hasMore: false, nextCursor: null },
          },
        });
      }),
      http.get(`${API_BASE}/rooms/${room.id}/polls/${activePoll.id}/results`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Poll results retrieved successfully',
          data: {
            pollId: activePoll.id,
            roomId: room.id,
            status: 'active',
            canViewResults: false,
            hasVoted: false,
            selectedOptionId: null,
            resultVersion: null,
            totalVotes: null,
            options: activePoll.options.map((opt) => ({
              optionId: opt.id,
              text: opt.text,
              votes: null,
              percentage: null,
            })),
            updatedAt: activePoll.updatedAt,
          },
        });
      }),
    );

    renderRoomDetailApp(room.id);

    expect(
      await screen.findByRole('heading', { name: 'Preferred retro format?' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Start / Stop / Continue')).toBeInTheDocument();
    expect(screen.getByText('4Ls')).toBeInTheDocument();
    expect(screen.getByText(/Created by Dana Host/i)).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /Create poll/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit draft/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Publish poll/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close poll/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit vote/i })).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Closed' }));
    expect(await screen.findByRole('heading', { name: /No closed polls/i })).toBeInTheDocument();
  });
});
