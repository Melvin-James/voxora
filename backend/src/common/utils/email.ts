export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) {
    return '***';
  }

  const localPart = normalized.slice(0, atIndex);
  const domainPart = normalized.slice(atIndex + 1);
  if (localPart.length <= 2) {
    return `${localPart[0] ?? '*'}***@${domainPart}`;
  }

  return `${localPart.slice(0, 2)}***@${domainPart}`;
}
