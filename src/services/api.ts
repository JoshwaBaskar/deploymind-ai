
import axios from 'axios';

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  timeout: 30000,
  withCredentials: true,
});

// Kept in memory for WebSocket authentication only.
let memoryToken: string | null = null;
let csrfToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(
  handler: (() => void) | null
): void {
  onUnauthorized = handler;
}

// Use HttpOnly cookie authentication for normal HTTP requests.
// Attach CSRF token to state-changing requests.
apiClient.interceptors.request.use((config) => {
  const method = (config.method || 'get').toLowerCase();

  const isUnsafeMethod = !['get', 'head', 'options'].includes(method);

  if (isUnsafeMethod && csrfToken) {
    config.headers['X-CSRF-Token'] = csrfToken;
  }

  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 401
    ) {
      const reqUrl = String(error.config?.url || '');

      const isAuthAttempt =
        reqUrl.includes('/auth/login') ||
        reqUrl.includes('/auth/register');

      if (!isAuthAttempt && onUnauthorized) {
        memoryToken = null;
        csrfToken = null;
        onUnauthorized();
      }
    }

    return Promise.reject(error);
  }
);

export function extractErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const data = errorData(err);
    return data?.error || data?.detail || err.message;
  }

  return err instanceof Error
    ? err.message
    : 'Unexpected error';
}

function errorData(
  err: unknown
): { error?: string; detail?: string } | undefined {
  if (!axios.isAxiosError(err)) return undefined;
  return err.response?.data as
    | { error?: string; detail?: string }
    | undefined;
}
