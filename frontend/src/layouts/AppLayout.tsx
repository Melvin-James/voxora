import { Outlet } from 'react-router';
import { AppHeader } from '@/components/organisms/AppHeader';
import { PageContainer } from '@/components/templates/PageContainer';

export function AppLayout() {
  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <AppHeader />
      <main className="flex-1 py-10 sm:py-14">
        <PageContainer>
          <Outlet />
        </PageContainer>
      </main>
      <footer className="border-t border-line bg-surface py-6">
        <PageContainer className="flex flex-col gap-2 text-xs text-ink-muted sm:flex-row sm:items-center sm:justify-between">
          <p>Voxora — Every Voice Matters.</p>
          <p>Real-Time Polling &amp; Room Discussion</p>
        </PageContainer>
      </footer>
    </div>
  );
}
