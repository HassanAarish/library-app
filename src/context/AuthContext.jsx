import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { user as userApi } from "@/lib/api";
import { setUnauthorizedHandler } from "@/lib/http";
import { clearSocialSessions } from "@/lib/socialAuth";
import { pushDevice } from "@/lib/pushDevice";
import { readingPosition } from "@/lib/readingPosition";
import { sessionFlags } from "@/lib/sessionFlags";
import { tokenStore } from "@/lib/tokenStore";

/**
 * Who is signed in (ported from the website's AuthContext). The token lives
 * in SecureStore; on start-up the profile is loaded from the backend, which is
 * the source of truth for the role.
 *
 * status: "loading" (restoring a saved token) | "guest" | "authenticated"
 *         | "offline" (a saved token, but the server couldn't be reached or
 *           failed: keep the session and let the user retry. Any other
 *           refusal (401, 403, 404 for a deleted account) signs out)
 */
const AuthContext = createContext(null);

const GUEST = { status: "guest", user: null, preferences: null };

/**
 * Failures that say nothing about the session: no connection, a server error
 * (cold start, deploy), a timeout or rate limit. Anything else (401, 403, the
 * 404 for a deleted account) means the session is over.
 */
const isTransient = (err) => {
  const status = err?.status ?? 0;
  return status === 0 || status >= 500 || status === 408 || status === 429;
};

export const AuthProvider = ({ children }) => {
  const queryClient = useQueryClient();
  const [state, setState] = useState({ status: "loading", user: null, preferences: null });
  // A clean-up already running: a refused request can trigger it twice (the
  // 401 handler and the caller that got the 401), and it must run once.
  const ending = useRef(null);
  // Only the newest profile load may change the state.
  const loadSeq = useRef(0);

  /**
   * Clear everything that belonged to this reader. `serverRefused`: the server
   * no longer takes this session's token, so the phone can't unregister itself
   * (the server drops it on a password change; account deletion removes it).
   */
  const endSession = useCallback(
    ({ serverRefused = false } = {}) => {
      if (ending.current) return ending.current;
      loadSeq.current += 1;
      ending.current = (async () => {
        try {
          // While the session token still works: no more pushes to this phone.
          if (serverRefused) pushDevice.forget();
          else await pushDevice.unregister();
          await tokenStore.set(null);
          clearSocialSessions();
          // Saved reading positions belong to this reader.
          readingPosition.clearAll();
          // Drop every cached response that belonged to this user.
          queryClient.clear();
          setState(GUEST);
        } finally {
          ending.current = null;
        }
      })();
      return ending.current;
    },
    [queryClient],
  );

  const signOut = useCallback(() => endSession(), [endSession]);

  const loadProfile = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const { user, preferences } = await userApi.profile();
      if (seq !== loadSeq.current) return null;
      setState({ status: "authenticated", user, preferences });
      return user;
    } catch (err) {
      if (seq !== loadSeq.current) return null;
      if (isTransient(err)) {
        setState({ status: "offline", user: null, preferences: null });
      } else {
        // The server ended this session (password changed, account blocked
        // or deleted): clear what signing out clears.
        await endSession({ serverRefused: true });
      }
      return null;
    }
  }, [endSession]);

  /** Call with the token from login / social login / 2FA. Resolves to the user. */
  const signIn = useCallback(
    async (token) => {
      sessionFlags.closingAccount = false;
      await tokenStore.set(token);
      setState((prev) => ({ ...prev, status: "loading" }));
      return loadProfile();
    },
    [loadProfile],
  );

  /** Re-pull user + preferences after a profile edit, without a loading flash. */
  const refreshProfile = useCallback(async () => {
    try {
      const { user, preferences } = await userApi.profile();
      setState((prev) => ({ ...prev, user, preferences }));
    } catch {
      // keep the current data; a 401 signs out via the handler below
    }
  }, []);

  // One-time session restore from the keystore.
  useEffect(() => {
    let cancelled = false;
    tokenStore.load().then((token) => {
      if (cancelled) return;
      if (token) loadProfile();
      else setState(GUEST);
    });
    return () => {
      cancelled = true;
    };
  }, [loadProfile]);

  // Any 401 from the API (expired token, password changed elsewhere, blocked
  // mid-session) ends the session. The server refuses the token by then.
  useEffect(() => {
    setUnauthorizedHandler(() => endSession({ serverRefused: true }));
    return () => setUnauthorizedHandler(() => {});
  }, [endSession]);

  const value = useMemo(
    () => ({
      ...state,
      isAuthenticated: state.status === "authenticated",
      signIn,
      signOut,
      refreshProfile,
      retry: loadProfile,
    }),
    [state, signIn, signOut, refreshProfile, loadProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
};
