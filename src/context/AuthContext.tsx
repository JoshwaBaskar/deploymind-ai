
import React, {
  createContext,
  useContext,
  useEffect,
  useState,
} from 'react';

import {
  apiClient,
  setAuthToken,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../services/api.ts';

import type { User } from '../types/deploymind.ts';

interface AuthContextValue {
  user: User | null;
  token: string | null;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  login: (email: string, password: string) => Promise<void>;
  register: (
    email: string,
    name: string,
    password: string,
    provisionSamples: boolean
  ) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    let cancelled = false;

    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setCsrfToken(null);
      setToken(null);
      setUser(null);
    });

    const restoreSession = async () => {
      try {
        const res = await apiClient.get<{ user: User }>('/auth/me');

        const csrfRes = await apiClient.get<{ csrfToken: string }>(
          '/auth/csrf'
        );

        if (!cancelled) {
          setUser(res.data.user);
          setCsrfToken(csrfRes.data.csrfToken);
        }
      } catch {
        if (!cancelled) {
          setAuthToken(null);
          setCsrfToken(null);
          setToken(null);
          setUser(null);
        }
      }
    };

    restoreSession();

    return () => {
      cancelled = true;
      setUnauthorizedHandler(null);
    };
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';

      if (next === 'dark') {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }

      return next;
    });
  };

  const login = async (email: string, password: string) => {
    const res = await apiClient.post<{
      token: string;
      user: User;
    }>('/auth/login', { email, password });

    setAuthToken(res.data.token);
    setToken(res.data.token);
    setUser(res.data.user);

    const csrfRes = await apiClient.get<{ csrfToken: string }>(
      '/auth/csrf'
    );

    setCsrfToken(csrfRes.data.csrfToken);
  };

  const register = async (
    email: string,
    name: string,
    password: string,
    provisionSamples: boolean
  ) => {
    const res = await apiClient.post<{
      token: string;
      user: User;
    }>('/auth/register', {
      email,
      name,
      password,
      provisionSamples,
    });

    setAuthToken(res.data.token);
    setToken(res.data.token);
    setUser(res.data.user);

    const csrfRes = await apiClient.get<{ csrfToken: string }>(
      '/auth/csrf'
    );

    setCsrfToken(csrfRes.data.csrfToken);
  };

  const logout = async () => {
    try {
      await apiClient.post('/auth/logout');
    } catch {
      // Continue clearing local authentication state.
    }

    setAuthToken(null);
    setCsrfToken(null);
    setToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        theme,
        toggleTheme,
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);

  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }

  return ctx;
}
