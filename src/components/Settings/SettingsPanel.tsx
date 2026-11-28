import React, { useEffect, useState } from 'react';
import { Settings as SettingsIcon, Sun, Moon, Sparkles, CheckCircle2, AlertCircle } from 'lucide-react';

export type ThemeMode = 'light' | 'dark';

interface SettingsPanelProps {
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ theme, onThemeChange }) => {
  const [aiReady, setAiReady] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) setAiReady(Boolean(data?.hasApiKey));
      })
      .catch(() => {
        if (!cancelled) setAiReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-xs p-5 sm:p-6 space-y-6">
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
          <div className="w-10 h-10 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 flex items-center justify-center shadow-xs">
            <SettingsIcon className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-black text-slate-900 dark:text-white">App Settings</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Theme preference (Dark / Light Mode) &amp; AI Question Service status
            </p>
          </div>
        </div>

        {/* Theme Switcher */}
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Appearance Mode (थीम चुनें)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Switch between Light Mode and Dark Mode. A4 PDF sheets always print on clean white paper.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onThemeChange('light')}
              className={`p-4 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center justify-between ${
                theme === 'light'
                  ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 ring-1 ring-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center">
                  <Sun className="w-5 h-5" />
                </div>
                <div>
                  <div className="font-bold text-sm text-slate-900 dark:text-white">Light Mode</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Bright &amp; crisp daytime view</div>
                </div>
              </div>
              {theme === 'light' && <CheckCircle2 className="w-5 h-5 text-blue-600 shrink-0" />}
            </button>

            <button
              type="button"
              onClick={() => onThemeChange('dark')}
              className={`p-4 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center justify-between ${
                theme === 'dark'
                  ? 'border-amber-400 bg-slate-800 ring-1 ring-amber-400'
                  : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-slate-900 text-amber-400 border border-slate-700 flex items-center justify-center">
                  <Moon className="w-5 h-5" />
                </div>
                <div>
                  <div className="font-bold text-sm text-slate-900 dark:text-white">Dark Mode</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Comfortable low-light view</div>
                </div>
              </div>
              {theme === 'dark' && <CheckCircle2 className="w-5 h-5 text-amber-400 shrink-0" />}
            </button>
          </div>
        </div>

        {/* Server-Side Gemini AI Status */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-500" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Gemini AI Question Service
            </h3>
          </div>

          <div
            className={`p-4 rounded-xl border text-xs flex items-start gap-3 ${
              aiReady
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
            }`}
          >
            {aiReady ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <div className="font-bold">
                {aiReady === null
                  ? 'Checking Gemini AI service status...'
                  : aiReady
                  ? 'Connected — Gemini AI Question Generator is ready'
                  : 'Gemini API key is managed in AI Studio Settings > Secrets'}
              </div>
              <p className="opacity-90 leading-relaxed">
                Your <code className="font-mono font-semibold">GEMINI_API_KEY</code> is securely managed on the server via AI Studio&apos;s{' '}
                <strong>Settings &gt; Secrets</strong> panel so it is never exposed in the browser.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
