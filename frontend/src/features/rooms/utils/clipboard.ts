import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';

export async function copyToClipboard(text: string, successMessage: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    notifyError('Clipboard copy is unavailable in this browser.', { id: TOAST_IDS.ROOM_ERROR });
    return false;
  }

  try {
    await navigator.clipboard.writeText(text);
    notifySuccess(successMessage, { id: TOAST_IDS.ROOM_ACTION });
    return true;
  } catch {
    notifyError('Unable to copy to clipboard. Copy the code manually.', {
      id: TOAST_IDS.ROOM_ERROR,
    });
    return false;
  }
}

export function buildRoomJoinLink(code: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return `${origin}/rooms/join?code=${encodeURIComponent(code)}`;
}
