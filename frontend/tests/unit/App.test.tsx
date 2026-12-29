import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';

function renderWithRouter(initialEntries: string[] = ['/']) {
  const store = setupStore();
  const router = createMemoryRouter(routes, { initialEntries });

  return render(
    <AppProviders store={store}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

describe('Voxora App Scaffold', () => {
  it('renders the landing page and opens the accessible Radix dialog', async () => {
    const user = userEvent.setup();
    renderWithRouter(['/']);

    expect(screen.getByText('Every Voice Matters.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /Voxora — Real-Time Polling & Room Discussion/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Platform Foundation/i }));
    expect(
      await screen.findByRole('dialog', { name: /Voxora Scaffolding Baseline/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Close$/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('navigates to the lazy-loaded system status page and renders MSW health response', async () => {
    const user = userEvent.setup();
    renderWithRouter(['/']);

    await user.click(screen.getByRole('link', { name: /^System Status$/i }));

    expect(await screen.findByRole('heading', { name: /System Status/i })).toBeInTheDocument();
    expect(await screen.findByText('API Healthy')).toBeInTheDocument();
    expect(screen.getByText('voxora-backend')).toBeInTheDocument();
  });

  it('renders the 404 page for unknown routes', async () => {
    renderWithRouter(['/non-existent-route']);

    expect(await screen.findByRole('heading', { name: /Page not found/i })).toBeInTheDocument();
  });
});
