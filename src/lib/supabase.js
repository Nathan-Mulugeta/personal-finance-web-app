import { createClient } from '@supabase/supabase-js'
import { Capacitor } from '@capacitor/core'
import { FinanceSms, getNativeSessionContext, refreshNativeSessionIfNeeded } from './native/financeSms'

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
export const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

// Check if environment variables are set
const isConfigured = supabaseUrl && supabaseAnonKey && 
  supabaseUrl !== 'your_supabase_project_url' && 
  supabaseAnonKey !== 'your_supabase_anon_key'

if (!isConfigured) {
  console.warn(
    '⚠️ Missing Supabase environment variables.\n' +
    'Please create a .env file in the root directory with:\n' +
    'VITE_SUPABASE_URL=your_supabase_project_url\n' +
    'VITE_SUPABASE_ANON_KEY=your_supabase_anon_key\n\n' +
    'The app will still load, but API calls will fail until configured.'
  )
}

// Abort any request that hangs longer than 90s: flaky mobile networks can
// leave a fetch pending indefinitely, which keeps loading flags (and the
// header sync indicator) stuck forever. Long AI calls (receipt parsing)
// finish well under this. Caller-provided abort signals are respected.
const fetchWithTimeout = (input, init = {}) => {
  if (init.signal || typeof AbortSignal.timeout !== 'function') {
    return fetch(input, init)
  }
  return fetch(input, { ...init, signal: AbortSignal.timeout(90000) })
}

const isAndroidNativeApp = Capacitor.getPlatform() === 'android';
const AUTH_STORAGE_KEY = (() => {
  try {
    const authUrl = new URL(supabaseUrl || 'https://placeholder.supabase.co');
    return `sb-${authUrl.hostname.split('.')[0]}-auth-token`;
  } catch {
    return 'supabase.auth.token';
  }
})();
export const NATIVE_SESSION_SYNC_KEY = 'finance.native.session.synced_at';
let nativeSessionReconciliation = null;

function readStoredAuthSession() {
  try {
    const stored = window.localStorage.getItem(AUTH_STORAGE_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

function jwtClaims(token) {
  try {
    const payload = token?.split('.')?.[1];
    if (!payload) return {};
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    return JSON.parse(atob(padded));
  } catch {
    return {};
  }
}

function isNewerAuthToken(candidate, current) {
  const candidateClaims = jwtClaims(candidate);
  const currentClaims = jwtClaims(current);
  if (!candidateClaims.exp || !currentClaims.exp) return Boolean(candidate && candidate !== current);
  return candidateClaims.iat > currentClaims.iat ||
    (candidateClaims.iat === currentClaims.iat && candidateClaims.exp >= currentClaims.exp && candidate !== current);
}

async function writeNativeSessionContext(session, context = {}) {
  if (!session?.access_token || !session?.refresh_token) return;
  try {
    const result = await FinanceSms.setSessionContext({
      supabaseUrl: context.supabaseUrl || supabaseUrl,
      anonKey: context.anonKey || supabaseAnonKey,
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
      expiresAt: session.expires_at || 0,
    });
    if (result?.updatedAt) {
      window.localStorage.setItem(NATIVE_SESSION_SYNC_KEY, String(result.updatedAt));
    }
  } catch {
    // Native background SMS logging is optional outside the app bridge.
  }
}

// Create client - Supabase client can be created even with invalid URLs
// It will just fail on actual API calls, which we handle gracefully
export const supabase = createClient(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    auth: {
      autoRefreshToken: !isAndroidNativeApp,
      persistSession: true,
      detectSessionInUrl: true,
      storageKey: AUTH_STORAGE_KEY,
    },
    global: { fetch: fetchWithTimeout },
  }
)

// Helper function to generate IDs
export function generateId(prefix) {
  const timestamp = Date.now()
  // 48 bits of entropy in the suffix. The old 3-digit random (1000 values)
  // collided by the birthday paradox once a batch created more than a handful
  // of rows in the same millisecond, and a duplicate transaction_id rejects
  // the entire batch INSERT. Keep the prefix_timestamp_suffix shape (readable,
  // time-sortable) but make the suffix effectively collision-proof.
  let random
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(6))
    random = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  } else {
    random = (
      Math.random().toString(36).slice(2, 8) +
      Math.random().toString(36).slice(2, 8)
    ).slice(0, 12)
  }
  return `${prefix}_${timestamp}_${random}`
}

// Cached user state to avoid redundant auth calls
let cachedUser = null
let userCacheTimestamp = 0
const USER_CACHE_TTL = 5000 // 5 seconds cache

/**
 * Get current user with caching to reduce redundant auth calls.
 * The cache is invalidated after 5 seconds or when auth state changes.
 * @returns {Promise<Object|null>} User object or null
 */
export async function getCurrentUser() {
  const now = Date.now()
  
  // Return cached user if still valid
  if (cachedUser && (now - userCacheTimestamp) < USER_CACHE_TTL) {
    return cachedUser
  }
  
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error) throw error
  
  // Cache the user
  cachedUser = user
  userCacheTimestamp = now
  
  return user
}

/**
 * Get current user synchronously from cache.
 * Returns null if no cached user available.
 * Use this only when you're certain the user has been fetched recently.
 * @returns {Object|null} Cached user object or null
 */
export function getCachedUser() {
  const now = Date.now()
  if (cachedUser && (now - userCacheTimestamp) < USER_CACHE_TTL) {
    return cachedUser
  }
  return null
}

/**
 * Clear the user cache. Call this on logout.
 */
export function clearUserCache() {
  cachedUser = null
  userCacheTimestamp = 0
}

/**
 * Set the cached user directly.
 * Use this when you receive the user from auth state change.
 * @param {Object|null} user - User object to cache
 */
export function setCachedUser(user) {
  cachedUser = user
  userCacheTimestamp = Date.now()
}

// Helper function to get current session
export async function getCurrentSession() {
  const { data: { session }, error } = await supabase.auth.getSession()
  if (error) throw error
  return session
}

/**
 * Android refreshes its shared encrypted session natively. Restore the newest
 * session into the WebView before authenticated routes read the old copy.
 */
export async function reconcileNativeWorkerSession(nativeSessionOverride = null) {
  if (!isAndroidNativeApp) return getCurrentSession();
  if (nativeSessionReconciliation) {
    const current = await nativeSessionReconciliation.catch(() => null);
    return nativeSessionOverride
      ? reconcileNativeWorkerSession(nativeSessionOverride)
      : current;
  }

  nativeSessionReconciliation = (async () => {
    // On Android, refresh is coordinated through the encrypted native session
    // so the WebView and SMS worker cannot consume the same refresh token.
    await supabase.auth.stopAutoRefresh();

    if (!nativeSessionOverride) {
      try {
        await refreshNativeSessionIfNeeded();
      } catch {
        // Read the last persisted session below; a temporary network failure
        // must not erase the credentials kept for retrying later.
      }
    }
    // Treat the encrypted store as authoritative. In particular, a delayed
    // worker broadcast must not restore a session after the user signed out.
    let nativeSession = null;
    try {
      nativeSession = await getNativeSessionContext();
    } catch {
      nativeSession = null;
    }

    const storedSession = readStoredAuthSession();
    if (nativeSession?.accessToken && nativeSession?.refreshToken) {
      const nativeClaims = jwtClaims(nativeSession.accessToken);
      const storedClaims = jwtClaims(storedSession?.access_token);
      const sameUser = !storedSession || !nativeClaims.sub || !storedClaims.sub || nativeClaims.sub === storedClaims.sub;
      const syncedAt = Number(window.localStorage.getItem(NATIVE_SESSION_SYNC_KEY) || 0);
      const nativeUpdatedAt = Number(nativeSession.updatedAt || 0);
      const nativeTokenExpired = nativeClaims.exp > 0 && nativeClaims.exp <= Date.now() / 1000;
      const nativeIsNewer = nativeUpdatedAt > syncedAt ||
        isNewerAuthToken(nativeSession.accessToken, storedSession?.access_token);
      if (sameUser && nativeIsNewer && !nativeTokenExpired) {
        try {
          await supabase.auth.setSession({
            access_token: nativeSession.accessToken,
            refresh_token: nativeSession.refreshToken,
          });
        } catch {
          // Keep checking the existing Supabase session if native restore fails.
        }
      } else if (storedSession?.access_token && storedSession?.refresh_token) {
        await writeNativeSessionContext(storedSession, nativeSession);
      }
    }

    const { data: { session }, error } = await supabase.auth.getSession();
    if (error) throw error;
    return session;
  })();

  try {
    return await nativeSessionReconciliation;
  } finally {
    nativeSessionReconciliation = null;
  }
}

// Listen for auth changes and update cache
supabase.auth.onAuthStateChange((_event, session) => {
  if (session?.user) {
    setCachedUser(session.user)
  } else {
    clearUserCache()
  }
})
