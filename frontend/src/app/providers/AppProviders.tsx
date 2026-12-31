import type { ReactNode } from 'react';
import { Toaster } from 'react-hot-toast';
import { Provider } from 'react-redux';
import { store as defaultStore, type AppStore } from '@/app/store/store';
import { AuthBootstrap } from '@/features/auth/components/AuthBootstrap';
import { GLOBAL_TOASTER_OPTIONS } from '@/lib/toast';

export interface AppProvidersProps {
  store?: AppStore;
  children: ReactNode;
}

export function AppProviders({ store = defaultStore, children }: AppProvidersProps) {
  return (
    <Provider store={store}>
      <AuthBootstrap />
      <Toaster position="top-center" toastOptions={GLOBAL_TOASTER_OPTIONS} />
      {children}
    </Provider>
  );
}
