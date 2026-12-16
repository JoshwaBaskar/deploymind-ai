import React, { useEffect, useState } from 'react';
import { RefreshCw, Save } from 'lucide-react';
import { ErrorBanner, PageHeader, SurfaceCard } from '../components/DesignSystem.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';

export function SettingsPage() {
  const { theme, toggleTheme } = useAuth();
  const { pushToast } = useToast();
  const [provider, setProvider] = useState<'ollama' | 'gemini' | 'auto'>('ollama');
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState('http://localhost:11434');
  const [ollamaModel, setOllamaModel] = useState('qwen2.5-coder:7b');
  const [geminiModel, setGeminiModel] = useState('gemini-2.5-flash');
  const [health, setHealth] = useState<{
    ollamaReachable: boolean;
    ollamaModels: string[];
    geminiConfigured: boolean;
    activeProvider: string;
    message: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadSettings = async () => {
    try {
      const res = await apiClient.get('/agent/status');
      setHealth(res.data.llmHealth);
      setProvider(res.data.config.provider);
      setOllamaBaseUrl(res.data.config.ollamaBaseUrl);
      setOllamaModel(res.data.config.ollamaModel);
      setGeminiModel(res.data.config.geminiModel);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await apiClient.put('/settings/llm', {
        provider,
        ollamaBaseUrl,
        ollamaModel,
        geminiModel,
      });
      await loadSettings();
      pushToast({ title: 'AI Engine Preferences Saved', variant: 'success' });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <PageHeader
        title="Settings &amp; AI Provider Configuration"
        description="Configure local Ollama model inference (free, private) or optional server-side provider fallback, plus interface theme preferences."
      />

      <ErrorBanner message={error} />

      {health && (
        <SurfaceCard className="p-5 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Live Provider Status
            </span>
            <button
              type="button"
              onClick={loadSettings}
              className="inline-flex items-center gap-1.5 text-[#263D65] dark:text-[#55D8E5] hover:underline"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Re-check</span>
            </button>
          </div>
          <div className="text-slate-600 dark:text-slate-300">{health.message}</div>
          <div className="font-mono text-slate-500 dark:text-slate-400">
            Active: {health.activeProvider} · Ollama: {health.ollamaReachable ? 'Connected' : 'Unreachable'} · Server
            Gemini Key: {health.geminiConfigured ? 'Configured' : 'Not set'}
          </div>
        </SurfaceCard>
      )}

      <SurfaceCard className="p-5">
        <form onSubmit={handleSave} className="space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            AI Inference Engine
          </h2>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Provider Mode
            </label>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as 'ollama' | 'gemini' | 'auto')}
              className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="ollama">Ollama (Local Free Inference)</option>
              <option value="auto">Auto (Ollama Primary, Gemini Server Fallback)</option>
              <option value="gemini">Gemini API (Server Environment Key)</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Ollama Base URL
              </label>
              <input
                type="url"
                value={ollamaBaseUrl}
                onChange={(e) => setOllamaBaseUrl(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Ollama Model
              </label>
              <input
                type="text"
                value={ollamaModel}
                onChange={(e) => setOllamaModel(e.target.value)}
                placeholder="qwen2.5-coder:7b"
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Gemini Model Alias (Optional Fallback)
            </label>
            <input
              type="text"
              list="gemini-model-options"
              value={geminiModel}
              onChange={(e) => setGeminiModel(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm font-mono text-slate-900 dark:text-slate-100"
            />
            <datalist id="gemini-model-options">
              <option value="gemini-2.5-flash" />
              <option value="gemini-3.5-flash-lite" />
              <option value="gemini-2.5-pro" />
            </datalist>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving...' : 'Save AI Settings'}</span>
          </button>
        </form>
      </SurfaceCard>

      <SurfaceCard className="p-5 flex items-center justify-between gap-4">
        <div>
          <div className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Interface Appearance
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Current theme: {theme === 'dark' ? 'Dark Midnight Navy' : 'Light Slate'}
          </div>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
        >
          Switch to {theme === 'dark' ? 'Light' : 'Dark'} Mode
        </button>
      </SurfaceCard>
    </div>
  );
}
