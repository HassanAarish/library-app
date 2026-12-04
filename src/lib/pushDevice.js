import { notifications } from "@/lib/api";

/**
 * Which push token this phone registered with the backend, so sign-out can
 * remove it again. Lives in memory: the app registers again on every start.
 */
let registered = null;
// Registrations still on their way, each with the session it was made in:
// sign-out waits for its own, or the phone would stay registered for a reader
// who has gone.
const pending = new Set();
// Bumped on every sign-out / forget. Work started for an earlier session must
// not touch the next one: a registration that lands late isn't recorded, and a
// removal that missed its deadline isn't sent (it would go out with the next
// reader's session and take this phone off their account).
let session = 0;

const GIVE_UP_MS = 3000;

export const pushDevice = {
  /** Tell the backend to push to this phone for the signed-in reader. */
  register: async ({ token, platform }) => {
    const entry = { session };
    entry.request = notifications.registerDevice({ token, platform }).then(() => {
      if (session === entry.session) registered = token;
      return token;
    });
    pending.add(entry);
    try {
      await entry.request;
    } finally {
      pending.delete(entry);
    }
  },

  /** The account was closed: the server already removed the phone. */
  forget: () => {
    session += 1;
    registered = null;
  },

  /**
   * Stop pushes to this phone. Call before the session token is cleared.
   * Forgets the token first, so a 401 that signs out again can't loop, and
   * gives up after a few seconds so sign-out never hangs.
   */
  unregister: async () => {
    const ending = session;
    session += 1;
    const known = registered;
    registered = null;
    const waiting = [...pending].filter((e) => e.session === ending).map((e) => e.request);

    let timedOut = false;
    let timer;
    const giveUp = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, GIVE_UP_MS);
    });
    const remove = async () => {
      const landed = (await Promise.allSettled(waiting))
        .filter((r) => r.status === "fulfilled")
        .map((r) => r.value);
      if (timedOut) return; // too late: the session token may be someone else's now
      const tokens = new Set([known, ...landed].filter(Boolean));
      await Promise.all(
        [...tokens].map((token) => notifications.unregisterDevice(token).catch(() => {})),
      );
    };
    await Promise.race([remove(), giveUp]);
    clearTimeout(timer);
  },
};
