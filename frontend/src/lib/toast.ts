import toast, { type ToastOptions } from 'react-hot-toast';

const BASE_TOAST_STYLE = {
  background: 'var(--voxora-surface)',
  color: 'var(--voxora-text)',
  border: '1px solid var(--voxora-border)',
  borderRadius: 'var(--voxora-radius-card)',
  fontSize: '0.875rem',
  boxShadow: '0 8px 24px rgba(23, 25, 35, 0.08)',
  maxWidth: '420px',
} as const;

export const TOAST_IDS = {
  AUTH_ACTION: 'voxora-auth-action',
  AUTH_ERROR: 'voxora-auth-error',
  ROOM_ACTION: 'voxora-room-action',
  ROOM_ERROR: 'voxora-room-error',
  POLL_ACTION: 'voxora-poll-action',
  POLL_ERROR: 'voxora-poll-error',
  CHAT_ERROR: 'voxora-chat-error',
  SESSION_EXPIRED: 'voxora-session-expired',
  NETWORK_ERROR: 'voxora-network-error',
} as const;

export const GLOBAL_TOASTER_OPTIONS: ToastOptions = {
  duration: 4000,
  style: BASE_TOAST_STYLE,
};

export function notifySuccess(message: string, options?: ToastOptions): string {
  return toast.success(message, options);
}

export function notifyError(message: string, options?: ToastOptions): string {
  return toast.error(message, options);
}

export function notifyInfo(message: string, options?: ToastOptions): string {
  return toast(message, options);
}

export function notifyLoading(message: string, options?: ToastOptions): string {
  return toast.loading(message, options);
}

export function dismissToast(toastId?: string): void {
  toast.dismiss(toastId);
}
