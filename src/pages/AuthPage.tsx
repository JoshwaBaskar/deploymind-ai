import React, { useEffect, useState } from 'react';
import { ArrowLeft, Lock, ShieldCheck, TerminalSquare } from 'lucide-react';
import { AtmosphericBackdrop } from '../components/DesignSystem.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';

interface AuthPageProps {
  initialMode?: 'login' | 'register';
  onBackToLanding?: () => void;
}

export function AuthPage({ initialMode, onBackToLanding }: AuthPageProps) {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>(initialMode || 'register');
  const [hasUsers, setHasUsers] = useState<boolean>(true);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [provisionSamples, setProvisionSamples] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiClient
      .get<{ hasUsers: boolean }>('/auth/bootstrap-status')
      .then((res) => {
        setHasUsers(res.data.hasUsers);
        if (!initialMode) {
          setMode(res.data.hasUsers ? 'login' : 'register');
        }
      })
      .catch(() => {});
  }, [initialMode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'register') {
        await register(email, name, password, provisionSamples);
      } else {
        await login(email, password);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen dm-hero-canvas text-[#172B46] dark:text-[#F8FAFC] flex flex-col lg:flex-row">
      <AtmosphericBackdrop variant="hero" />

      {/* Left Architecture Summary */}
      <div className="relative z-10 lg:w-1/2 p-8 sm:p-12 lg:p-16 flex flex-col justify-between border-b border-[#263D65]/12 lg:border-b-0 lg:border-r dark:border-white/12 dm-glass-nav">
        <div>
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="h-9 w-9 rounded-lg bg-gradient-to-br from-[#36C6C9] via-[#263D65] to-[#9749D5] flex items-center justify-center text-white font-bold text-sm shadow-[0_4px_14px_rgba(54,198,201,0.3)]">
                DM
              </span>
              <span className="font-display text-lg font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC]">
                DeployMind AI
              </span>
            </div>
            {onBackToLanding && (
              <button
                type="button"
                onClick={onBackToLanding}
                className="inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-[#172B46] dark:text-slate-300 dark:hover:text-[#55D8E5] transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Overview</span>
              </button>
            )}
          </div>

          <h1 className="mt-12 font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC] max-w-xl [text-wrap:balance]">
            Autonomous software reliability from repository analysis to verified recovery.
          </h1>
          <p className="mt-4 text-slate-600 dark:text-slate-200/85 text-sm sm:text-base leading-relaxed max-w-lg">
            Detect syntax, security, dependency, and deployment misconfigurations across Python, Node.js, and 14 cloud platforms. Review isolated branch diffs and verify tests before opening a Pull Request.
          </p>

          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-xl">
            <div className="p-4 rounded-xl dm-glass">
              <TerminalSquare className="h-5 w-5 text-[#36C6C9]" />
              <h2 className="mt-3 text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">Isolated Branch Repairs</h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                Patches are staged on dedicated repair branches and verified against allowlisted test commands before human merge approval.
              </p>
            </div>
            <div className="p-4 rounded-xl dm-glass">
              <ShieldCheck className="h-5 w-5 text-[#9749D5] dark:text-[#55D8E5]" />
              <h2 className="mt-3 text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">Multi-User GitHub Isolation</h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                Each engineer connects their own GitHub account via OAuth &amp; GitHub App permissions with AES-256-GCM encryption at rest.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-[#263D65]/12 dark:border-white/12 text-xs text-slate-500 dark:text-slate-300/75">
          Detect · Diagnose · Repair · Deploy · Trust
        </div>
      </div>

      {/* Right Glass Auth Form */}
      <div className="relative z-10 lg:w-1/2 p-8 sm:p-12 flex items-center justify-center">
        <div className="w-full max-w-md rounded-2xl dm-glass-strong p-6 sm:p-8">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                {mode === 'register'
                  ? hasUsers
                    ? 'Create engineer account'
                    : 'Claim initial admin workspace'
                  : 'Sign in to workspace'}
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-300/80">
                {mode === 'register'
                  ? 'Session credentials stay strictly in memory with scrypt password hashing.'
                  : 'Authenticate with your DeployMind account.'}
              </p>
            </div>
            <Lock className="h-5 w-5 text-[#36C6C9] shrink-0" />
          </div>

          <div className="mt-6 flex p-1 rounded-lg bg-slate-100/90 border border-[#263D65]/12 dark:bg-[#172B46]/70 dark:border-white/12">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`flex-1 py-2 text-xs font-medium rounded-md transition-colors ${
                mode === 'login'
                  ? 'bg-white text-[#172B46] shadow-xs dark:bg-[#263D65] dark:text-[#F8FAFC]'
                  : 'text-slate-600 hover:text-[#172B46] dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`flex-1 py-2 text-xs font-medium rounded-md transition-colors ${
                mode === 'register'
                  ? 'bg-white text-[#172B46] shadow-xs dark:bg-[#263D65] dark:text-[#F8FAFC]'
                  : 'text-slate-600 hover:text-[#172B46] dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-lg border border-[#EC4D9B]/45 bg-rose-50 text-rose-800 dark:bg-[#EC4D9B]/15 dark:text-rose-100 text-xs"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1.5">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  autoComplete="name"
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full h-10 px-3 rounded-lg border border-[#263D65]/15 bg-white/85 text-[#172B46] dark:border-white/15 dark:bg-[#172B46]/70 dark:text-[#F8FAFC] text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/50"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1.5">
                Work Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="engineer@company.com"
                className="w-full h-10 px-3 rounded-lg border border-[#263D65]/15 bg-white/85 text-[#172B46] dark:border-white/15 dark:bg-[#172B46]/70 dark:text-[#F8FAFC] text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/50"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1.5">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={8}
                maxLength={256}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full h-10 px-3 rounded-lg border border-[#263D65]/15 bg-white/85 text-[#172B46] dark:border-white/15 dark:bg-[#172B46]/70 dark:text-[#F8FAFC] text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/50"
              />
            </div>

            {mode === 'register' && (
              <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300/85 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={provisionSamples}
                  onChange={(e) => setProvisionSamples(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 dark:border-white/25 bg-white dark:bg-[#172B46] text-[#36C6C9]"
                />
                <span>
                  Provision two sample demonstration repositories (Python Billing &amp; Node Worker) so I can test detection, repairs, and verification immediately.
                </span>
              </label>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full h-10 rounded-lg dm-btn-primary disabled:opacity-60 text-sm font-medium"
            >
              {loading
                ? 'Authenticating...'
                : mode === 'register'
                ? 'Create Workspace Account'
                : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
