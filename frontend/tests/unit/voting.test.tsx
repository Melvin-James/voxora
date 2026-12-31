import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { setAuthenticatedSession } from '@/features/auth/authSlice';
import type { Poll, PollResultsData, RoomDetail } from '@/types/api';
import { API_BASE, mockAuthenticatedUser } from '../mocks/handlers';
import { server } from '../setup';

type SocketListener = (...args: unknown[]) => void;

const listeners = new Map<string, Set<SocketListener>>();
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

function makeRoom(role: 'owner' | 'member', id = '507f1f77bcf86cd799439055'): RoomDetail {
  return {
    id,
    name: 'Realtime Vote Room',
    description: 'Single-choice voting room',
    code: 'VX-VOTE55',
    owner: {
      id: role === 'owner' ? mockAuthenticatedUser.id : 'owner-other',
      displayName: role === 'owner' ? mockAuthenticatedUser.displayName : 'Dana Owner',
    },
    role,
    memberCount: 3,
    joinedAt: '2026-12-31T10:00:00.000Z',
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
  };
}

function makePoll(status: 'draft' | 'active' | 'closed' = 'active'): Poll {
  return {
    id: '607f1f77bcf86cd799439077',
    roomId: '507f1f77bcf86cd799439055',
    question: 'Which deployment target first?',
    options: [
      { id: '607f1f77bcf86cd799439701', text: 'Render API' },
      { id: '607f1f77bcf86cd799439702', text: 'Vercel Edge' },
    ],
    status,
    createdBy: { id: 'owner-other', displayName: 'Dana Owner' },
    publishedAt: status === 'draft' ? null : '2026-12-31T10:05:00.000Z',
    closedAt: status === 'closed' ? '2026-12-31T10:20:00.000Z' : null,
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:05:00.000Z',
  };
}

describe('Single-Choice Voting UI, Visibility, Socket Live Updates & Accessibility', () => {
  afterEach(() => {
    listeners.clear();
    mockSocket.emitted = [];
    mockSocket.connected = true;
  });

  it('hides results before voting for ordinary members, prevents empty/duplicate submits, casts vote, and applies live & reconnect socket updates cleanly', async () => {
    const user = userEvent.setup();
    const room = makeRoom('member');
    const poll = makePoll('active');
    let resultsFetchCount = 0;
    let votePostCount = 0;
    let resolveVote!: () => void;
    const voteGate = new Promise<void>((r) => {
      resolveVote = r;
    });

    let currentResults: PollResultsData = {
      pollId: poll.id,
      roomId: room.id,
      status: 'active',
      canViewResults: false,
      hasVoted: false,
      selectedOptionId: null,
      resultVersion: null,
      totalVotes: null,
      options: [
        { optionId: poll.options[0]!.id, text: 'Render API', votes: null, percentage: null },
        { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: null, percentage: null },
      ],
      updatedAt: '2026-12-31T10:05:00.000Z',
    };

    server.use(
      http.get(`${API_BASE}/rooms/${room.id}`, () =>
        HttpResponse.json({ success: true, message: 'OK', data: room }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/polls`, () =>
        HttpResponse.json({
          success: true,
          message: 'OK',
          data: { polls: [poll], pagination: { limit: 20, hasMore: false, nextCursor: null } },
        }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/polls/${poll.id}/results`, () => {
        resultsFetchCount += 1;
        return HttpResponse.json({ success: true, message: 'OK', data: currentResults });
      }),
      http.post(`${API_BASE}/rooms/${room.id}/polls/${poll.id}/votes`, async ({ request }) => {
        votePostCount += 1;
        const body = (await request.json()) as { optionId: string };
        await voteGate;
        currentResults = {
          pollId: poll.id,
          roomId: room.id,
          status: 'active',
          canViewResults: true,
          hasVoted: true,
          selectedOptionId: body.optionId,
          resultVersion: 2,
          totalVotes: 1,
          options: [
            { optionId: poll.options[0]!.id, text: 'Render API', votes: 1, percentage: 100 },
            { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: 0, percentage: 0 },
          ],
          updatedAt: '2026-12-31T10:06:00.000Z',
        };
        return HttpResponse.json(
          {
            success: true,
            message: 'Vote recorded successfully',
            data: {
              vote: {
                id: 'vote-1',
                pollId: poll.id,
                roomId: room.id,
                optionId: body.optionId,
                createdAt: '2026-12-31T10:06:00.000Z',
              },
              results: currentResults,
            },
          },
          { status: 201 },
        );
      }),
    );

    renderRoomApp(room.id);

    // Ordinary non-voter sees radio selector and privacy notice — ZERO progressbars or vote counts
    expect(
      await screen.findByRole('radiogroup', { name: /Poll choices/i }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Live results become visible after you submit your vote or the poll closes/i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/votes cast/i)).not.toBeInTheDocument();

    // Defensive client cache guard: even if an active socket payload somehow arrived before voting,
    // counts do not enter non-voter cache!
    act(() => {
      mockSocket.trigger('poll:results:updated', {
        pollId: poll.id,
        roomId: room.id,
        status: 'active',
        resultVersion: 2,
        totalVotes: 9,
        options: [
          { optionId: poll.options[0]!.id, text: 'Render API', votes: 9, percentage: 100 },
          { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: 0, percentage: 0 },
        ],
        updatedAt: '2026-12-31T10:06:00.000Z',
      });
    });
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    // Submitting without choosing shows validation error
    await user.click(screen.getByRole('button', { name: /Submit vote/i }));
    expect(
      await screen.findByText(/Select an option before submitting your vote/i),
    ).toBeInTheDocument();
    expect(votePostCount).toBe(0);

    // Select option 1 (single-choice radio) & submit -> check disabled loading state prevents double click
    const opt1Radio = screen.getByRole('radio', { name: 'Render API' });
    const opt2Radio = screen.getByRole('radio', { name: 'Vercel Edge' });
    await user.click(opt2Radio);
    expect(opt2Radio).toBeChecked();
    expect(opt1Radio).not.toBeChecked();
    await user.click(opt1Radio);
    expect(opt1Radio).toBeChecked();
    expect(opt2Radio).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: /Submit vote/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Submitting…/i })).toBeDisabled();
    });
    expect(votePostCount).toBe(1);

    resolveVote();

    const pollCard = screen.getByRole('article');
    expect(await within(pollCard).findByText('Your vote has been recorded.')).toBeInTheDocument();
    expect(within(pollCard).getByText('1 vote cast')).toBeInTheDocument();
    expect(within(pollCard).getByText('Your vote')).toBeInTheDocument();
    expect(
      within(pollCard).queryByRole('button', { name: /Submit vote/i }),
    ).not.toBeInTheDocument();

    // Live socket update (resultVersion 3) updates tallies immediately
    act(() => {
      mockSocket.trigger('poll:results:updated', {
        pollId: poll.id,
        roomId: room.id,
        status: 'active',
        resultVersion: 3,
        totalVotes: 2,
        options: [
          { optionId: poll.options[0]!.id, text: 'Render API', votes: 1, percentage: 50 },
          { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: 1, percentage: 50 },
        ],
        updatedAt: '2026-12-31T10:07:00.000Z',
      });
    });
    expect(await screen.findByText('2 votes cast')).toBeInTheDocument();

    // Stale event (resultVersion 2 <= 3) must be ignored
    act(() => {
      mockSocket.trigger('poll:results:updated', {
        pollId: poll.id,
        roomId: room.id,
        status: 'active',
        resultVersion: 2,
        totalVotes: 1,
        options: [
          { optionId: poll.options[0]!.id, text: 'Render API', votes: 1, percentage: 100 },
          { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: 0, percentage: 0 },
        ],
        updatedAt: '2026-12-31T10:06:00.000Z',
      });
    });
    expect(screen.getByText('2 votes cast')).toBeInTheDocument();

    // Socket disconnect & reconnect triggers room rejoin + authoritative GET /results refetch
    const fetchesBeforeReconnect = resultsFetchCount;
    currentResults = {
      ...currentResults,
      resultVersion: 4,
      totalVotes: 3,
      options: [
        { optionId: poll.options[0]!.id, text: 'Render API', votes: 2, percentage: 66.7 },
        { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: 1, percentage: 33.3 },
      ],
    };

    act(() => {
      mockSocket.trigger('disconnect');
      mockSocket.trigger('connect');
    });
    expect(await screen.findByText('3 votes cast')).toBeInTheDocument();
    expect(resultsFetchCount).toBeGreaterThan(fetchesBeforeReconnect);

    // Closed poll event flips UI cleanly to read-only Final results
    act(() => {
      mockSocket.trigger('poll:results:updated', {
        pollId: poll.id,
        roomId: room.id,
        status: 'closed',
        resultVersion: 5,
        totalVotes: 3,
        options: [
          { optionId: poll.options[0]!.id, text: 'Render API', votes: 2, percentage: 66.7 },
          { optionId: poll.options[1]!.id, text: 'Vercel Edge', votes: 1, percentage: 33.3 },
        ],
        updatedAt: '2026-12-31T10:15:00.000Z',
      });
    });
    expect(await screen.findByText('Final results')).toBeInTheDocument();
  });

  it('shows live results to owners before voting, handles duplicate vote 409 safely, and keeps closed/draft polls read-only', async () => {
    const user = userEvent.setup();
    const room = makeRoom('owner');
    const activePoll = makePoll('active');
    const draftPoll = { ...makePoll('draft'), id: '607f1f77bcf86cd799439088', question: 'Draft?' };
    const closedPoll = {
      ...makePoll('closed'),
      id: '607f1f77bcf86cd799439099',
      question: 'Closed poll?',
    };

    server.use(
      http.get(`${API_BASE}/rooms/${room.id}`, () =>
        HttpResponse.json({ success: true, message: 'OK', data: room }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/polls`, () =>
        HttpResponse.json({
          success: true,
          message: 'OK',
          data: {
            polls: [activePoll, draftPoll, closedPoll],
            pagination: { limit: 20, hasMore: false, nextCursor: null },
          },
        }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/polls/${activePoll.id}/results`, () =>
        HttpResponse.json({
          success: true,
          message: 'OK',
          data: {
            pollId: activePoll.id,
            roomId: room.id,
            status: 'active',
            canViewResults: true,
            hasVoted: false,
            selectedOptionId: null,
            resultVersion: 1,
            totalVotes: 0,
            options: [
              { optionId: activePoll.options[0]!.id, text: 'Render API', votes: 0, percentage: 0 },
              { optionId: activePoll.options[1]!.id, text: 'Vercel Edge', votes: 0, percentage: 0 },
            ],
            updatedAt: '2026-12-31T10:05:00.000Z',
          },
        }),
      ),
      http.get(`${API_BASE}/rooms/${room.id}/polls/${closedPoll.id}/results`, () =>
        HttpResponse.json({
          success: true,
          message: 'OK',
          data: {
            pollId: closedPoll.id,
            roomId: room.id,
            status: 'closed',
            canViewResults: true,
            hasVoted: false,
            selectedOptionId: null,
            resultVersion: 3,
            totalVotes: 2,
            options: [
              {
                optionId: closedPoll.options[0]!.id,
                text: 'Render API',
                votes: 2,
                percentage: 100,
              },
              { optionId: closedPoll.options[1]!.id, text: 'Vercel Edge', votes: 0, percentage: 0 },
            ],
            updatedAt: '2026-12-31T10:20:00.000Z',
          },
        }),
      ),
      http.post(`${API_BASE}/rooms/${room.id}/polls/${activePoll.id}/votes`, () =>
        HttpResponse.json(
          {
            success: false,
            message: 'You have already voted on this poll',
            error: { code: 'VOTE_ALREADY_CAST' },
          },
          { status: 409 },
        ),
      ),
    );

    renderRoomApp(room.id);

    // Owner sees live results (0 votes) BEFORE voting AND still has voting form
    expect(await screen.findByText('Live results (Owner view)')).toBeInTheDocument();
    expect(screen.getByText('No votes cast yet')).toBeInTheDocument();

    const activeArticle = screen.getByRole('article', { name: 'Which deployment target first?' });
    expect(within(activeArticle).getByRole('button', { name: /Submit vote/i })).toBeEnabled();

    // Draft article has no voting radio controls or result bars
    const draftArticle = screen.getByRole('article', { name: 'Draft?' });
    expect(within(draftArticle).queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(within(draftArticle).queryByRole('progressbar')).not.toBeInTheDocument();

    // Closed article shows read-only final results and no voting controls
    const closedArticle = screen.getByRole('article', { name: 'Closed poll?' });
    expect(await within(closedArticle).findByText('Final results')).toBeInTheDocument();
    expect(within(closedArticle).queryByRole('radiogroup')).not.toBeInTheDocument();

    // Duplicate vote error shows informative toast (NEVER success toast)
    await user.click(within(activeArticle).getByRole('radio', { name: 'Render API' }));
    await user.click(within(activeArticle).getByRole('button', { name: /Submit vote/i }));
    expect(await screen.findByText('You have already voted on this poll.')).toBeInTheDocument();
    expect(screen.queryByText('Your vote has been recorded.')).not.toBeInTheDocument();
  });
});
