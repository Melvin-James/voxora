import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { store as defaultStore, type AppStore } from '@/app/store/store';

export interface AppProvidersProps {
  store?: AppStore;
  children: ReactNode;
}

export function AppProviders({ store = defaultStore, children }: AppProvidersProps) {
  return <Provider store={store}>{children}</Provider>;
}
