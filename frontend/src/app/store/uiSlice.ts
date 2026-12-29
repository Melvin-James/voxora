import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { SocketConnectionStatus } from '@/services/socket/socketEvents';

export interface UiState {
  socketStatus: SocketConnectionStatus;
}

const initialState: UiState = {
  socketStatus: 'disconnected',
};

const uiSlice = createSlice({
  name: 'ui',
  initialState,
  reducers: {
    setSocketStatus(state, action: PayloadAction<SocketConnectionStatus>) {
      state.socketStatus = action.payload;
    },
  },
});

export const { setSocketStatus } = uiSlice.actions;
export const uiReducer = uiSlice.reducer;
