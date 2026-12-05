import React, { useCallback, useEffect, useRef, useState } from 'react';
import CodeEditor, { CodeEditorHandle } from './components/CodeEditor.tsx';
import IoPanel, { TerminalSegment, TerminalStatus } from './components/IoPanel.tsx';
import { LANGUAGES } from './templates.js';
import {
  InputExpectation,
  analyzeInputExpectation,
  codeRequiresInput,
  extractFirstPrompt,
} from './utils/inputAnalysis.ts';
import { compileDirectInBrowser } from './utils/cloudCompiler.ts';

type Language = 'c' | 'cpp';
type AiMode = 'error_doctor' | 'xray_trace' | 'old_modern' | 'boss_challenge';
type AiTone = 'desi' | 'pro';

interface AiResponse {
  title: string;
  reply: string;
  patchedCode: string;
  sampleStdin: string;
}

interface CompileApiResponse {
  status: 'compiled' | 'success' | 'compile_error' | 'runtime_error';
  compilerBackend?: 'local' | 'cloud';
  stdout?: string;
  stderr?: string;
  warnings?: string;
  errorMessage?: string;
  executionTimeMs?: number | null;
}

const AI_ACTIONS: Array<{ id: AiMode; title: string; desc: string }> = [
  {
    id: 'error_doctor',
    title: 'Error Doctor',
    desc: 'Pinpoints bugs with line numbers and offers a 1-click fix.',
  },
  {
    id: 'xray_trace',
    title: 'X-Ray Trace',
    desc: 'Step-by-step dry run of variables, loops, and memory.',
  },
  {
    id: 'old_modern',
    title: 'Old ↔ Modern',
    desc: 'Converts Turbo C/C++ idioms to modern C17/C++20 or optimizes.',
  },
  {
    id: 'boss_challenge',
    title: 'Boss Challenge',
    desc: 'Generates a bite-sized challenge with starter code & prompt.',
  },
];

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadInitialStats(): { xp: number; streak: number } {
  const savedXp = Number(localStorage.getItem('sandip-studio-xp') || '0');
  const savedStreak = Number(localStorage.getItem('sandip-studio-streak') || '1');
  const lastDay = localStorage.getItem('sandip-studio-last-day');
  const today = getTodayKey();

  if (!lastDay) {
    localStorage.setItem('sandip-studio-last-day', today);
    localStorage.setItem('sandip-studio-streak', '1');
    return { xp: Number.isFinite(savedXp) ? savedXp : 0, streak: 1 };
  }

  if (lastDay === today) {
    return {
      xp: Number.isFinite(savedXp) ? savedXp : 0,
      streak: Number.isFinite(savedStreak) && savedStreak > 0 ? savedStreak : 1,
    };
  }

  const prev = new Date(`${lastDay}T00:00:00Z`).getTime();
  const curr = new Date(`${today}T00:00:00Z`).getTime();
  const diffDays = Math.round((curr - prev) / (1000 * 60 * 60 * 24));
  const nextStreak = diffDays === 1 ? savedStreak + 1 : 1;
  localStorage.setItem('sandip-studio-last-day', today);
  localStorage.setItem('sandip-studio-streak', String(nextStreak));
  return { xp: Number.isFinite(savedXp) ? savedXp : 0, streak: nextStreak };
}

async function fetchCompileWithRetry(
  payload: {
    language: Language;
    code: string;
    stdin?: string;
    checkOnly?: boolean;
  },
  onWaking: () => void,
  signal?: AbortSignal
): Promise<CompileApiResponse> {
  const attempt = async (): Promise<Response> => {
    const reqController = new AbortController();
    const timeoutId = setTimeout(() => reqController.abort(), 45000);
    const onParentAbort = () => reqController.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      return await fetch('/api/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: reqController.signal,
      });
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onParentAbort);
    }
  };

  let res: Response;
  try {
    res = await attempt();
    if (res.status === 404 || res.status === 405) {
      // Static host (e.g., Vercel) without Express backend -> run directly in browser
      return await compileDirectInBrowser(payload, signal);
    }
    if (res.status === 502 || res.status === 503) {
      throw new Error(`HTTP_${res.status}`);
    }
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    onWaking();
    await new Promise((r) => setTimeout(r, 1500));
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      res = await attempt();
      if (res.status === 404 || res.status === 405) {
        return await compileDirectInBrowser(payload, signal);
      }
    } catch (retryErr) {
      if (signal?.aborted) {
        throw retryErr;
      }
      return await compileDirectInBrowser(payload, signal);
    }
  }

  if (!res.ok && res.status >= 500) {
    return await compileDirectInBrowser(payload, signal);
  }

  return (await res.json()) as CompileApiResponse;
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('compiler-theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [language, setLanguage] = useState<Language>('cpp');
  const [codeByLang, setCodeByLang] = useState<Record<Language, string>>({
    c: LANGUAGES.c.template,
    cpp: LANGUAGES.cpp.template,
  });

  const [zenMode, setZenMode] = useState(false);
  const [stats, setStats] = useState(loadInitialStats);

  const [termStatus, setTermStatus] = useState<TerminalStatus>('idle');
  const [segments, setSegments] = useState<TerminalSegment[]>([]);
  const [hasError, setHasError] = useState(false);
  const [executionTimeMs, setExecutionTimeMs] = useState<number | null>(null);
  const [backendMode, setBackendMode] = useState<'local' | 'cloud' | null>(null);

  const [typedLine, setTypedLine] = useState('');
  const [collectedLines, setCollectedLines] = useState<string[]>([]);
  const [enteredCount, setEnteredCount] = useState(0);
  const [inputSpec, setInputSpec] = useState<InputExpectation>({
    expectedCount: 1,
    lineOriented: false,
  });
  const shownPromptRef = useRef('');

  const [aiAvailable, setAiAvailable] = useState(false);
  const [aiLabOpen, setAiLabOpen] = useState(false);
  const [aiTone, setAiTone] = useState<AiTone>('desi');
  const [activeAiMode, setActiveAiMode] = useState<AiMode | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResponse, setAiResponse] = useState<AiResponse | null>(null);
  const [aiError, setAiError] = useState('');
  const [appliedNotice, setAppliedNotice] = useState('');

  const [splitPercent, setSplitPercent] = useState(56);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const editorRef = useRef<CodeEditorHandle | null>(null);
  const isDraggingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const segSeqRef = useRef(0);

  const awardXp = useCallback((delta: number) => {
    setStats((prev) => {
      const nextXp = prev.xp + delta;
      localStorage.setItem('sandip-studio-xp', String(nextXp));
      return { ...prev, xp: nextXp };
    });
  }, []);

  const appendSegment = useCallback(
    (kind: TerminalSegment['kind'], text: string) => {
      if (!text) return;
      segSeqRef.current += 1;
      const id = `seg_${segSeqRef.current}`;
      setSegments((prev) => [...prev, { id, kind, text }]);
    },
    []
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('compiler-theme', theme);
  }, [theme]);

  useEffect(() => {
    let active = true;
    fetch('/api/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data && typeof data.aiAvailable === 'boolean') {
          setAiAvailable(data.aiAvailable);
        }
      })
      .catch(() => {
        // Ignore config fetch failure
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && zenMode) {
        setZenMode(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [zenMode]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingRef.current || !workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const next = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(78, Math.max(30, next)));
    };

    const handleMouseUp = () => {
      if (isDraggingRef.current) {
        isDraggingRef.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const currentLangMeta = LANGUAGES[language];
  const currentCode = codeByLang[language];

  const handleCodeChange = useCallback(
    (nextCode: string) => {
      setCodeByLang((prev) => ({
        ...prev,
        [language]: nextCode,
      }));
    },
    [language]
  );

  const handleClearTerminal = useCallback(() => {
    abortControllerRef.current?.abort();
    setTermStatus('idle');
    setSegments([]);
    setHasError(false);
    setExecutionTimeMs(null);
    setBackendMode(null);
    setTypedLine('');
    setCollectedLines([]);
    setEnteredCount(0);
    shownPromptRef.current = '';
  }, []);

  const handleLanguageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextLang = e.target.value as Language;
    setLanguage(nextLang);
    handleClearTerminal();
    setAiResponse(null);
    setAiError('');
    setAppliedNotice('');
  };

  const handleReset = () => {
    setCodeByLang((prev) => ({
      ...prev,
      [language]: LANGUAGES[language].template,
    }));
    handleClearTerminal();
    setAiResponse(null);
    setAiError('');
    setAppliedNotice('');
  };

  const handleDownload = () => {
    const blob = new Blob([currentCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = currentLangMeta.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const renderCompileResult = useCallback(
    (data: CompileApiResponse, inlinePromptShown: string) => {
      if (data.compilerBackend) {
        setBackendMode(data.compilerBackend);
      }
      if (typeof data.executionTimeMs === 'number') {
        setExecutionTimeMs(data.executionTimeMs);
      }

      if (data.status === 'compile_error') {
        setHasError(true);
        appendSegment(
          'error',
          `Compilation Failed:\n${data.errorMessage || data.stderr || ''}`
        );
        return;
      }

      if (data.warnings && data.warnings.trim() && !inlinePromptShown) {
        appendSegment('warn', `${data.warnings.trimEnd()}\n\n`);
      }

      let outText = data.stdout || '';
      if (inlinePromptShown && outText.startsWith(inlinePromptShown)) {
        outText = outText.slice(inlinePromptShown.length);
      }

      if (data.status === 'runtime_error') {
        if (outText) appendSegment('stdout', outText);
        if (data.stderr) appendSegment('stderr', data.stderr);
        setHasError(true);
        appendSegment('error', `\n${data.errorMessage || 'Runtime Error'}`);
        return;
      }

      if (outText) {
        appendSegment('stdout', outText);
      } else if (!data.stderr && !inlinePromptShown) {
        appendSegment('info', '(Program exited with no output.)');
      }
      if (data.stderr) {
        appendSegment('stderr', data.stderr);
      }
      awardXp(25);
    },
    [appendSegment, awardXp]
  );

  const executeWithStdin = useCallback(
    async (stdinValue: string, inlinePromptShown: string) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setTermStatus('running');
      try {
        const data = await fetchCompileWithRetry(
          { language, code: currentCode, stdin: stdinValue },
          () => setTermStatus('waking'),
          controller.signal
        );
        renderCompileResult(data, inlinePromptShown);
        setTermStatus('done');
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        setHasError(true);
        appendSegment(
          'error',
          'Unable to reach the compiler server. Please try again in a few seconds.'
        );
        setTermStatus('done');
      } finally {
        abortControllerRef.current = null;
      }
    },
    [language, currentCode, renderCompileResult, appendSegment]
  );

  const handleCompileAndRun = useCallback(async () => {
    if (
      termStatus === 'compiling' ||
      termStatus === 'waking' ||
      termStatus === 'running'
    ) {
      return;
    }

    if (zenMode) {
      setZenMode(false);
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setSegments([]);
    setHasError(false);
    setExecutionTimeMs(null);
    setBackendMode(null);
    setTypedLine('');
    setCollectedLines([]);
    setEnteredCount(0);
    shownPromptRef.current = '';

    const needsInput = codeRequiresInput(currentCode);

    try {
      if (!needsInput) {
        // Step 1: No input calls -> compile and run immediately
        setTermStatus('compiling');
        const data = await fetchCompileWithRetry(
          { language, code: currentCode, stdin: '' },
          () => setTermStatus('waking'),
          controller.signal
        );
        renderCompileResult(data, '');
        setTermStatus('done');
        return;
      }

      // Step 1: Compile first (`checkOnly: true`)
      setTermStatus('compiling');
      const checkData = await fetchCompileWithRetry(
        { language, code: currentCode, checkOnly: true },
        () => setTermStatus('waking'),
        controller.signal
      );

      if (checkData.status === 'compile_error') {
        renderCompileResult(checkData, '');
        setTermStatus('done');
        return;
      }

      if (checkData.compilerBackend) {
        setBackendMode(checkData.compilerBackend);
      }
      if (checkData.warnings && checkData.warnings.trim()) {
        appendSegment('warn', `${checkData.warnings.trimEnd()}\n`);
      }

      // Step 2: Detect prompt & expected input count, then display inline prompt + cursor
      const firstPrompt = extractFirstPrompt(currentCode);
      const spec = analyzeInputExpectation(currentCode);
      shownPromptRef.current = firstPrompt;
      setInputSpec(spec);

      if (firstPrompt) {
        appendSegment('stdout', firstPrompt);
      }

      setTermStatus('collecting_input');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      setHasError(true);
      appendSegment(
        'error',
        'Unable to reach the compiler server. Please try again in a few seconds.'
      );
      setTermStatus('done');
    } finally {
      abortControllerRef.current = null;
    }
  }, [
    termStatus,
    zenMode,
    currentCode,
    language,
    renderCompileResult,
    appendSegment,
  ]);

  // Step 3: Commit typed line on Enter and auto-run as soon as expectedCount is satisfied
  const handleCommitInputLine = useCallback(
    (line: string, forceRun = false) => {
      if (termStatus !== 'collecting_input') return;

      const hasMoreTyped = line.length > 0;
      const nextLines =
        forceRun && !hasMoreTyped && collectedLines.length > 0
          ? collectedLines
          : [...collectedLines, line];

      if (!forceRun || hasMoreTyped || collectedLines.length === 0) {
        appendSegment('input', `${line}\n`);
      }

      setTypedLine('');
      setCollectedLines(nextLines);

      const countSoFar = inputSpec.lineOriented
        ? nextLines.length
        : nextLines.join(' ').trim().split(/\s+/).filter(Boolean).length;

      setEnteredCount(countSoFar);

      if (forceRun || countSoFar >= inputSpec.expectedCount) {
        const finalStdin = nextLines.join('\n');
        void executeWithStdin(finalStdin, shownPromptRef.current);
      }
    },
    [
      termStatus,
      collectedLines,
      appendSegment,
      inputSpec,
      executeWithStdin,
    ]
  );

  const consoleTextForAi = segments
    .map((s) => s.text)
    .join('')
    .slice(0, 4000);

  const runAiAssist = useCallback(
    async (mode: AiMode, toneOverride?: AiTone) => {
      if (aiLoading) return;
      const chosenTone = toneOverride || aiTone;
      setAiLabOpen(true);
      setActiveAiMode(mode);
      setAiLoading(true);
      setAiError('');
      setAppliedNotice('');

      try {
        const response = await fetch('/api/ai-assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            tone: chosenTone,
            language,
            code: currentCode,
            stdin: collectedLines.join('\n'),
            errorOutput: consoleTextForAi,
          }),
        });

        const data = await response.json();
        if (!response.ok) {
          setAiResponse(null);
          setAiError(data.error || 'AI Lab request failed.');
          return;
        }

        setAiResponse(data as AiResponse);
        awardXp(15);

        if (mode === 'boss_challenge' && data.patchedCode) {
          setCodeByLang((prev) => ({
            ...prev,
            [language]: data.patchedCode,
          }));
          handleClearTerminal();
          setAppliedNotice(
            'Challenge starter code loaded into editor. Hit Compile & Run!'
          );
        }
      } catch {
        setAiResponse(null);
        setAiError('Unable to reach the AI Lab service.');
      } finally {
        setAiLoading(false);
      }
    },
    [
      aiLoading,
      aiTone,
      language,
      currentCode,
      collectedLines,
      consoleTextForAi,
      awardXp,
      handleClearTerminal,
    ]
  );

  const handleApplyPatch = () => {
    if (!aiResponse?.patchedCode) return;
    setCodeByLang((prev) => ({
      ...prev,
      [language]: aiResponse.patchedCode,
    }));
    setAppliedNotice('Updated code applied to editor.');
  };

  const startDrag = () => {
    isDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const isBusy =
    termStatus === 'compiling' ||
    termStatus === 'waking' ||
    termStatus === 'running';

  return (
    <div className="app-shell">
      <header className="toolbar">
        <div className="toolbar-left">
          <div className="brand">
            <span className="brand-badge-gradient" aria-hidden="true">
              {'</>'}
            </span>
            <h1 className="brand-title">Sandip CPP Studio</h1>
            <span className="universal-pill">Universal C &amp; C++</span>
          </div>

          <div className="lang-select-wrap">
            <label htmlFor="language-select" className="sr-only">
              Programming Language
            </label>
            <select
              id="language-select"
              className="toolbar-select"
              value={language}
              onChange={handleLanguageChange}
            >
              <option value="c">{LANGUAGES.c.label}</option>
              <option value="cpp">{LANGUAGES.cpp.label}</option>
            </select>
          </div>
        </div>

        <div className="toolbar-right">
          <div className="xp-streak-badge" title="Daily streak and coding XP">
            <span>🔥 {stats.streak}</span>
            <span className="xp-divider">·</span>
            <span>⚡ {stats.xp} XP</span>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label={
              theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'
            }
            title={
              theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'
            }
          >
            {theme === 'dark' ? (
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
            <span className="btn-label-desktop">
              {theme === 'dark' ? 'Light' : 'Dark'}
            </span>
          </button>

          <button
            type="button"
            className={`btn btn-secondary ${zenMode ? 'btn-active' : ''}`}
            onClick={() => setZenMode((z) => !z)}
            title="Toggle Zen Mode (full-screen editor)"
          >
            <span>{zenMode ? 'Exit Zen' : 'Zen Mode'}</span>
          </button>

          <button
            type="button"
            className={`btn btn-secondary ${aiLabOpen ? 'btn-active' : ''}`}
            onClick={() => {
              if (zenMode) setZenMode(false);
              setAiLabOpen((open) => !open);
            }}
            title="Toggle AI Lab Co-Pilot"
          >
            <span>AI Lab</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleDownload}
            title={`Download ${currentLangMeta.filename}`}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <span className="btn-label-desktop">Download</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleReset}
            title="Reset code to starter template"
          >
            Reset
          </button>

          <button
            type="button"
            className="btn btn-run-gradient"
            onClick={handleCompileAndRun}
            disabled={isBusy}
            title="Compile & Run (Ctrl+Enter)"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M4 2.5v11l9-5.5-9-5.5z" />
            </svg>
            <span>
              {termStatus === 'waking'
                ? 'Waking...'
                : termStatus === 'compiling'
                  ? 'Compiling...'
                  : termStatus === 'running'
                    ? 'Running...'
                    : 'Compile & Run'}
            </span>
          </button>
        </div>
      </header>

      <main ref={workspaceRef} className={`workspace ${zenMode ? 'zen-workspace' : ''}`}>
        <section
          className={`pane-left ${zenMode ? 'zen-pane-left' : ''}`}
          style={{ '--left-width': `${splitPercent}%` } as React.CSSProperties}
        >
          <CodeEditor
            ref={editorRef}
            value={currentCode}
            onChange={handleCodeChange}
            onRun={handleCompileAndRun}
            filename={currentLangMeta.filename}
            theme={theme}
            language={language}
            zenMode={zenMode}
          />
        </section>

        {!zenMode && (
          <>
            <div
              className="split-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize editor and console panels"
              onMouseDown={startDrag}
            />

            <section className="pane-right">
              <IoPanel
                status={termStatus}
                segments={segments}
                hasError={hasError}
                executionTimeMs={executionTimeMs}
                backendMode={backendMode}
                typedLine={typedLine}
                onTypedLineChange={setTypedLine}
                enteredCount={enteredCount}
                expectedCount={inputSpec.expectedCount}
                onCommitInputLine={handleCommitInputLine}
                onClear={handleClearTerminal}
                onAiFixAndRoast={() => runAiAssist('error_doctor')}
                aiLoading={aiLoading}
              />
            </section>
          </>
        )}

        {!zenMode && aiLabOpen && (
          <aside className="ai-lab-drawer bento-card" aria-label="AI Lab Co-Pilot">
            <div className="pane-header ai-lab-header">
              <span className="pane-title">AI Lab Co-Pilot</span>
              <div className="ai-lab-header-controls">
                <div className="tone-switcher" role="group" aria-label="AI Tone">
                  <button
                    type="button"
                    className={`tone-btn ${aiTone === 'desi' ? 'active' : ''}`}
                    onClick={() => setAiTone('desi')}
                  >
                    Desi
                  </button>
                  <button
                    type="button"
                    className={`tone-btn ${aiTone === 'pro' ? 'active' : ''}`}
                    onClick={() => setAiTone('pro')}
                  >
                    Pro
                  </button>
                </div>
                <button
                  type="button"
                  className="explain-dismiss"
                  onClick={() => setAiLabOpen(false)}
                  aria-label="Close AI Lab"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="ai-lab-body">
              {!aiAvailable && (
                <div className="ai-config-banner">
                  Set <code>GEMINI_API_KEY</code> on the server to activate AI Lab actions.
                </div>
              )}

              <div className="ai-cards-grid">
                {AI_ACTIONS.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className={`ai-action-card ${activeAiMode === action.id ? 'active' : ''}`}
                    onClick={() => runAiAssist(action.id)}
                    disabled={aiLoading}
                  >
                    <span className="ai-card-title">{action.title}</span>
                    <span className="ai-card-desc">{action.desc}</span>
                  </button>
                ))}
              </div>

              {aiLoading && (
                <div className="ai-result-card">
                  <div className="ai-result-title">Working on it...</div>
                  <p className="ai-result-reply">
                    Analyzing your {currentLangMeta.filename} code...
                  </p>
                </div>
              )}

              {!aiLoading && aiError && (
                <div className="ai-result-card ai-result-error">
                  <div className="ai-result-title">AI Lab Notice</div>
                  <p className="ai-result-reply">{aiError}</p>
                </div>
              )}

              {!aiLoading && aiResponse && (
                <div className="ai-result-card">
                  <div className="ai-result-header">
                    <span className="ai-result-title">{aiResponse.title}</span>
                    {aiResponse.patchedCode && activeAiMode !== 'boss_challenge' && (
                      <button
                        type="button"
                        className="btn-apply"
                        onClick={handleApplyPatch}
                      >
                        Apply to Editor
                      </button>
                    )}
                  </div>

                  <div className="ai-result-reply">{aiResponse.reply}</div>

                  {appliedNotice && (
                    <div className="ai-applied-notice">{appliedNotice}</div>
                  )}

                  {aiResponse.patchedCode && (
                    <pre className="ai-code-preview">{aiResponse.patchedCode}</pre>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </main>

      <footer className="status-footer">
        <span>{currentLangMeta.standardLabel} · UTF-8</span>
        <span>Built for Students · Inspired by Sandeep Sir · Sandip CPP Studio</span>
      </footer>
    </div>
  );
}
