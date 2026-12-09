// Remembers that this browser asked for a reset link, so a wrong password
// shortly after can explain that the new password only works once it is set
// on the page the email link opens. That page often opens in a different
// browser (Gmail on iPhone opens links in Chrome while the customer shops in
// Safari), where nothing here can see it.
//
// localStorage, not sessionStorage: the customer often closes the tab to
// check email and comes back in a new one.

const KEY = "dd:reset-requested";
const TTL_MS = 60 * 60 * 1000;

function normalize(email: string): string {
  return (email || "").trim().toLowerCase();
}

export function markResetRequested(email: string, now = Date.now()): void {
  const e = normalize(email);
  if (!e) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ e, t: now }));
  } catch {
    // Private mode / disabled storage: the plain wrong-password copy shows.
  }
}

export function isResetPending(email: string, now = Date.now()): boolean {
  const e = normalize(email);
  if (!e) return false;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as { e?: unknown; t?: unknown };
    if (typeof saved.t !== "number" || now - saved.t > TTL_MS || now < saved.t) {
      localStorage.removeItem(KEY);
      return false;
    }
    return saved.e === e;
  } catch {
    return false;
  }
}

export function clearResetPending(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Best-effort cleanup.
  }
}
