import React, { useEffect, useRef } from 'react';

export interface TerminalSegment {
  id: string;
  kind: 'stdout' | 'stderr' | 'input' | 'warn' | 'error' | 'info';
  text: string;
}

export type TerminalStatus =
  | 'idle'
  | 'compiling'
  | 'waking'
  | 'running'
  | 'collecting_input'
  | 'done';

export interface IoPanelProps {
  status: TerminalStatus;
  segments: TerminalSegment[];
  hasError: boolean;
  executionTimeMs: number | null;
  backendMode: 'local' | 'cloud' | null;
  typedLine: string;
  onTypedLineChange: (val: string) => void;
  enteredCount: number;
  expectedCount: number;
  onCommitInputLine: (line: string, forceRun?: boolean) => void;
  onClear: () => void;
  onAiFixAndRoast: () => void;
  aiLoading: boolean;
}

export default function IoPanel({
  status,
  segments,
  hasError,
  executionTimeMs,
  backendMode,
  typedLine,
  onTypedLineChange,
  enteredCount,
  expectedCount,
  onCommitInputLine,
  onClear,
  onAiFixAndRoast,
  aiLoading,
}: IoPanelProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);

  const isCollecting = status === 'collecting_input';

  useEffect(() => {
    if (isCollecting) {
      requestAnimationFrame(() => {
        inlineInputRef.current?.focus();
      });
    }
  }, [isCollecting, enteredCount]);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [segments, typedLine, status]);

  const handleFocusTerminal = () => {
    if (isCollecting) {
      inlineInputRef.current?.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isCollecting) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      onCommitInputLine(typedLine, false);
    }
  };

  const hasContent = status !== 'idle' || segments.length > 0;

  return (
    <div className="io-panel output-panel full-height-console bento-card">
      <div className="pane-header output-header">
        <div className="output-header-left">
          <span className="pane-title">Output Console</span>
          {status === 'compiling' && (
            <span className="status-pill status-pill-amber">Compiling</span>
          )}
          {status === 'waking' && (
            <span className="status-pill status-pill-amber">Waking Server</span>
          )}
          {status === 'collecting_input' && (
            <span className="status-pill status-pill-ready">
              Waiting for input ({Math.min(enteredCount, expectedCount)}/{expectedCount})...
            </span>
          )}
          {status === 'running' && (
            <span className="status-pill status-pill-amber">Running</span>
          )}
          {status === 'done' && typeof executionTimeMs === 'number' && (
            <span className="exec-time">
              Executed in {executionTimeMs}ms
              {backendMode === 'cloud' ? ' (Cloud)' : ''}
            </span>
          )}
        </div>

        <div className="output-header-actions">
          {isCollecting && (
            <button
              type="button"
              className="btn-subtle btn-run-now"
              onClick={() => onCommitInputLine(typedLine, true)}
              title="Run program now with inputs entered so far"
            >
              Run Now
            </button>
          )}
          {hasError && (
            <button
              type="button"
              className="btn-subtle btn-fix-roast"
              onClick={onAiFixAndRoast}
              disabled={aiLoading}
            >
              AI Fix &amp; Roast
            </button>
          )}
          <button
            type="button"
            className="btn-subtle"
            onClick={onClear}
            disabled={!hasContent}
          >
            Clear
          </button>
        </div>
      </div>

      <div
        ref={bodyRef}
        className="output-body terminal-body"
        onClick={handleFocusTerminal}
      >
        {status === 'idle' && segments.length === 0 && (
          <div className="output-placeholder">
            Click &quot;Compile &amp; Run&quot; or press Ctrl+Enter to compile and execute your program.
          </div>
        )}

        {status === 'compiling' && segments.length === 0 && (
          <div className="output-placeholder">Compiling &amp; running...</div>
        )}

        {status === 'waking' && (
          <div className="output-placeholder status-waking-text">
            Waking up compiler server (takes ~30s on first open)...
          </div>
        )}

        {(segments.length > 0 || isCollecting) && status !== 'waking' && (
          <div className="terminal-stream">
            {segments.map((seg) => (
              <span key={seg.id} className={`term-seg term-${seg.kind}`}>
                {seg.text}
              </span>
            ))}

            {isCollecting && (
              <span className="term-live-input-wrap">
                <span className="term-seg term-input">{typedLine}</span>
                <span className="terminal-cursor" aria-hidden="true" />
                <input
                  ref={inlineInputRef}
                  type="text"
                  className="terminal-hidden-input"
                  value={typedLine}
                  onChange={(e) => onTypedLineChange(e.target.value)}
                  onKeyDown={handleKeyDown}
                  aria-label="Terminal inline input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
