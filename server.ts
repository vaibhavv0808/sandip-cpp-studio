import express, { NextFunction, Request, Response } from 'express';
import { ChildProcess, ExecFileOptions, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type Language = 'c' | 'cpp';
type AiMode = 'error_doctor' | 'xray_trace' | 'old_modern' | 'boss_challenge';
type AiTone = 'desi' | 'pro';

interface SignalInfo {
  signal: string;
  label: string;
}

interface ExecFileResult {
  error: Error | null;
  stdout: string;
  stderr: string;
}

interface WandboxResponse {
  status?: string;
  signal?: string;
  compiler_error?: string;
  compiler_message?: string;
  program_output?: string;
  program_error?: string;
}

interface LocalTerminalSession {
  kind: 'local';
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  killedByUser: boolean;
  timedOut: boolean;
  cleanup: () => Promise<void>;
}

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const TMP_DIR = os.tmpdir();
const COMPAT_DIR = path.join(TMP_DIR, 'sandip_cpp_compat');
const UNBUF_HEADER_PATH = path.join(COMPAT_DIR, 'unbuf_init.h');

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const COMPILE_TIMEOUT_MS = 15000;
const RUN_TIMEOUT_MS = 5000;
const TERMINAL_TIMEOUT_MS = 5000;
const MAX_CODE_BYTES = 256 * 1024;
const MAX_STDIN_BYTES = 1024 * 1024;
const WANDBOX_ENDPOINT = 'https://wandbox.org/api/compile.json';
const GODBOLT_BASE = 'https://godbolt.org/api/compiler';

const activeSessions = new Map<string, LocalTerminalSession>();

const C_BASE_FLAGS = [
  '-std=gnu17',
  '-O2',
  '-fcommon',
  '-Wno-implicit-function-declaration',
  '-Wno-implicit-int',
  '-Wno-return-type',
  '-Wno-deprecated-declarations',
  '-Dgets(x)=fgets((x),1024,stdin)',
];

const CPP_BASE_FLAGS = [
  '-std=gnu++20',
  '-O2',
  '-fpermissive',
  '-Wno-write-strings',
  '-Wno-return-type',
  '-Wno-deprecated-declarations',
];

const WINDOWS_COMPILER_DIRS = [
  'C:\\MinGW\\bin',
  'C:\\msys64\\ucrt64\\bin',
  'C:\\msys64\\mingw64\\bin',
  'C:\\Program Files (x86)\\Dev-Cpp\\MinGW64\\bin',
  'C:\\Program Files\\CodeBlocks\\MinGW\\bin',
];

const SIGNAL_EXIT_MAP: Record<number, SignalInfo> = {
  132: { signal: 'SIGILL', label: 'Illegal Instruction' },
  134: { signal: 'SIGABRT', label: 'Aborted' },
  135: { signal: 'SIGBUS', label: 'Bus Error' },
  136: { signal: 'SIGFPE', label: 'Floating Point Exception' },
  137: { signal: 'SIGKILL', label: 'Killed (Memory or Resource Limit)' },
  139: { signal: 'SIGSEGV', label: 'Segmentation Fault' },
  3221225477: { signal: 'SIGSEGV', label: 'Segmentation Fault' },
  3221225620: { signal: 'SIGFPE', label: 'Floating Point Exception' },
  3221225725: { signal: 'SIGSEGV', label: 'Stack Overflow' },
};

const SIGNAL_LABEL_MAP: Record<string, string> = {
  SIGILL: 'Illegal Instruction',
  SIGABRT: 'Aborted',
  SIGBUS: 'Bus Error',
  SIGFPE: 'Floating Point Exception',
  SIGKILL: 'Killed (Memory or Resource Limit)',
  SIGSEGV: 'Segmentation Fault',
};

const UNBUF_INIT_HEADER = `#ifndef SANDIP_UNBUF_INIT_H
#define SANDIP_UNBUF_INIT_H
#include <stdio.h>
#ifdef __cplusplus
extern "C" {
#endif
__attribute__((constructor)) static void _sandip_unbuf_io(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  setvbuf(stderr, NULL, _IONBF, 0);
}
#ifdef __cplusplus
}
#endif
#endif
`;

const COMPAT_HEADERS: Record<string, string> = {
  'unbuf_init.h': UNBUF_INIT_HEADER,
  'conio.h': `#ifndef SANDIP_STUDIO_CONIO_H
#define SANDIP_STUDIO_CONIO_H
#include <stdio.h>
#ifdef __cplusplus
extern "C" {
#endif
static inline void clrscr(void) {}
static inline int getch(void) {
    int ch = getchar();
    return ch == EOF ? 0 : ch;
}
static inline int getche(void) {
    int ch = getchar();
    if (ch != EOF) putchar(ch);
    return ch == EOF ? 0 : ch;
}
static inline void gotoxy(int x, int y) { (void)x; (void)y; }
static inline void textcolor(int color) { (void)color; }
static inline void textbackground(int color) { (void)color; }
static inline int kbhit(void) { return 0; }
#define cprintf printf
#define cscanf scanf
#ifdef __cplusplus
}
#endif
#endif
`,
  'dos.h': `#ifndef SANDIP_STUDIO_DOS_H
#define SANDIP_STUDIO_DOS_H
#ifdef _WIN32
#include <windows.h>
static inline void delay(unsigned int ms) {
    Sleep(ms > 250 ? 250 : ms);
}
#else
#include <unistd.h>
static inline void delay(unsigned int ms) {
    usleep((ms > 250 ? 250 : ms) * 1000u);
}
#endif
#endif
`,
  'alloc.h': `#ifndef SANDIP_STUDIO_ALLOC_H
#define SANDIP_STUDIO_ALLOC_H
#include <stdlib.h>
#endif
`,
  'iostream.h': `#ifndef SANDIP_STUDIO_IOSTREAM_H
#define SANDIP_STUDIO_IOSTREAM_H
#include <iostream>
using namespace std;
#endif
`,
  'iomanip.h': `#ifndef SANDIP_STUDIO_IOMANIP_H
#define SANDIP_STUDIO_IOMANIP_H
#include <iomanip>
using namespace std;
#endif
`,
  'fstream.h': `#ifndef SANDIP_STUDIO_FSTREAM_H
#define SANDIP_STUDIO_FSTREAM_H
#include <fstream>
using namespace std;
#endif
`,
};

app.use(express.json({ limit: '2mb' }));

function execFileAsync(
  cmd: string,
  args: string[],
  options: ExecFileOptions
): Promise<ExecFileResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, options, (error, stdout, stderr) => {
      resolve({
        error: error as Error | null,
        stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
        stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
      });
    });
  });
}

async function resolveCompiler(binaryName: 'gcc' | 'g++'): Promise<string | null> {
  const pathCheck = await execFileAsync(binaryName, ['--version'], {
    timeout: 3000,
    maxBuffer: 256 * 1024,
  });
  if (!pathCheck.error) {
    return binaryName;
  }

  if (process.platform === 'win32') {
    for (const dir of WINDOWS_COMPILER_DIRS) {
      const candidate = path.join(dir, `${binaryName}.exe`);
      if (fsSync.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

async function hasScriptBinary(): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const check = await execFileAsync('script', ['--version'], {
    timeout: 2000,
    maxBuffer: 64 * 1024,
  });
  return !check.error;
}

async function ensureCompatHeaders(): Promise<void> {
  await fs.mkdir(COMPAT_DIR, { recursive: true });
  await Promise.all(
    Object.entries(COMPAT_HEADERS).map(([filename, content]) =>
      fs.writeFile(path.join(COMPAT_DIR, filename), content, 'utf8')
    )
  );
}

function buildLocalCompileArgs(
  language: Language,
  srcFile: string,
  outFile: string
): string[] {
  if (language === 'c') {
    return [
      ...C_BASE_FLAGS,
      '-include',
      UNBUF_HEADER_PATH,
      `-I${COMPAT_DIR}`,
      srcFile,
      '-lm',
      '-o',
      outFile,
    ];
  }
  return [
    ...CPP_BASE_FLAGS,
    '-include',
    UNBUF_HEADER_PATH,
    `-I${COMPAT_DIR}`,
    srcFile,
    '-pthread',
    '-o',
    outFile,
  ];
}

function prepareSourceCode(language: Language, rawCode: string): string {
  if (language === 'cpp') {
    return rawCode.replace(/\bvoid([ \t]+)main([ \t]*\()/g, 'int$1main$2');
  }
  return rawCode;
}

function sanitizeCompilerOutput(
  text: string,
  srcFile: string,
  displayFilename: string
): string {
  if (!text) return '';
  return text.split(srcFile).join(displayFilename);
}

function killChildProcess(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/f', '/t']);
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore if already exited
    }
  }
}

function classifyExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  opts: { killedByUser?: boolean; timedOut?: boolean; outputLimitExceeded?: boolean }
): string {
  if (opts.killedByUser) {
    return 'Process stopped by user.';
  }
  if (opts.timedOut) {
    return 'Time Limit Exceeded: Program terminated after 5 seconds.';
  }
  if (opts.outputLimitExceeded) {
    return 'Output Limit Exceeded: Program output exceeded the 4 MB buffer limit.';
  }
  if (signal) {
    const label = SIGNAL_LABEL_MAP[signal] || 'Terminated by Signal';
    return `Runtime Error: ${label} (${signal})`;
  }
  if (typeof code === 'number' && SIGNAL_EXIT_MAP[code]) {
    const mapped = SIGNAL_EXIT_MAP[code];
    return `Runtime Error: ${mapped.label} (${mapped.signal})`;
  }
  return '';
}

interface GodboltLine {
  text: string;
}

interface GodboltResponse {
  code?: number;
  didExecute?: boolean;
  stdout?: GodboltLine[];
  stderr?: GodboltLine[];
  buildResult?: {
    code?: number;
    timedOut?: boolean;
    stdout?: GodboltLine[];
    stderr?: GodboltLine[];
    execTime?: number;
  };
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

async function callGodbolt(
  language: Language,
  preparedCode: string,
  stdin: string,
  displayFilename: string,
  signal?: AbortSignal
) {
  const compilerId = language === 'c' ? 'cg132' : 'g132';
  const baseFlags = language === 'c' ? C_BASE_FLAGS : CPP_BASE_FLAGS;
  const extraFlags =
    language === 'c'
      ? ['-fno-diagnostics-color', '-include', 'unbuf_init.h', '-I.', '-lm']
      : ['-fno-diagnostics-color', '-include', 'unbuf_init.h', '-I.', '-pthread'];

  const files = Object.entries(COMPAT_HEADERS).map(([filename, contents]) => ({
    filename,
    contents,
  }));

  const startTime = performance.now();
  const response = await fetch(`${GODBOLT_BASE}/${compilerId}/compile`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      source: preparedCode,
      files,
      options: {
        userArguments: [...baseFlags, ...extraFlags].join(' '),
        executeParameters: { args: '', stdin },
        compilerOptions: { executorRequest: true },
      },
    }),
    signal,
  });

  if (!response.ok) {
    throw new Error(`Godbolt compiler returned HTTP ${response.status}`);
  }

  const data = (await response.json()) as GodboltResponse;
  const executionTimeMs = Math.max(
    1,
    Math.round(performance.now() - startTime)
  );

  const buildCode = data.buildResult?.code ?? 0;
  const buildMsgs = (data.buildResult?.stderr ?? [])
    .map((l) => stripAnsi(l.text))
    .join('\n')
    .replace(/<source>/g, displayFilename);

  const hasCompilerFailure = buildCode !== 0 || data.didExecute === false;
  if (hasCompilerFailure) {
    return {
      isInfraTransient: false,
      hasCompilerFailure: true,
      compilerMsg: buildMsgs || 'Compilation failed.',
      stdout: '',
      stderr: '',
      exitNum: buildCode || 1,
      signalStr: '',
      runtimeError: '',
      executionTimeMs: null,
    };
  }

  const stdout = (data.stdout ?? []).map((l) => l.text).join('\n');
  const stderr = (data.stderr ?? []).map((l) => l.text).join('\n');
  const exitNum = typeof data.code === 'number' ? data.code : 0;

  let runtimeError = '';
  if (data.buildResult?.timedOut) {
    runtimeError = 'Time Limit Exceeded: Program terminated.';
  } else if (SIGNAL_EXIT_MAP[exitNum]) {
    const mapped = SIGNAL_EXIT_MAP[exitNum];
    runtimeError = `Runtime Error: ${mapped.label} (${mapped.signal})`;
  } else if (/Program terminated with signal/i.test(stderr)) {
    runtimeError = `Runtime Error: ${stderr.trim()}`;
  }

  return {
    isInfraTransient: false,
    hasCompilerFailure: false,
    compilerMsg: buildMsgs,
    stdout,
    stderr,
    exitNum,
    signalStr: '',
    runtimeError,
    executionTimeMs,
  };
}

async function callWandboxOnce(
  language: Language,
  preparedCode: string,
  stdin: string,
  displayFilename: string,
  signal?: AbortSignal
) {
  const compiler = language === 'c' ? 'gcc-head-c' : 'gcc-head';
  const baseFlags = language === 'c' ? C_BASE_FLAGS : CPP_BASE_FLAGS;
  const extraFlags =
    language === 'c'
      ? ['-include', 'unbuf_init.h', '-I.', '-lm']
      : ['-include', 'unbuf_init.h', '-I.', '-pthread'];

  const compilerOptionRaw = [...baseFlags, ...extraFlags].join('\n');
  const codes = Object.entries(COMPAT_HEADERS).map(([file, code]) => ({
    file,
    code,
  }));

  const startTime = performance.now();
  const response = await fetch(WANDBOX_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      compiler,
      code: preparedCode,
      codes,
      stdin,
      'compiler-option-raw': compilerOptionRaw,
    }),
    signal,
  });

  if (!response.ok) {
    throw new Error(`Cloud compiler returned HTTP ${response.status}`);
  }

  const data = (await response.json()) as WandboxResponse;
  const executionTimeMs = Math.max(
    1,
    Math.round(performance.now() - startTime)
  );

  const rawCompilerMsg = data.compiler_error || data.compiler_message || '';
  const compilerMsg = rawCompilerMsg.replace(
    /\bprog\.(?:cpp|cc|c)\b/g,
    displayFilename
  );

  const stdout = data.program_output || '';
  const stderr = data.program_error || '';
  const exitNum =
    data.status !== undefined && data.status !== '' ? Number(data.status) : 0;
  const signalStr = typeof data.signal === 'string' ? data.signal.trim() : '';

  const isInfraTransient =
    (exitNum === 126 && !stdout) ||
    /OCI runtime error|crun:|Resource temporarily unavailable|catatonit/i.test(
      `${compilerMsg}\n${stderr}`
    );

  const hasCompilerFailure =
    Boolean(data.compiler_error && data.compiler_error.trim()) ||
    (!stdout &&
      !stderr &&
      !signalStr &&
      exitNum !== 0 &&
      /\berror:|fatal error:|undefined reference|ld returned/i.test(compilerMsg));

  let runtimeError = '';
  if (!hasCompilerFailure) {
    if (signalStr) {
      const upperSignal = signalStr.toUpperCase();
      const friendly =
        upperSignal.includes('SEGV') || /segmentation/i.test(signalStr)
          ? 'Segmentation Fault (SIGSEGV)'
          : upperSignal.includes('FPE') || /floating/i.test(signalStr)
            ? 'Floating Point Exception (SIGFPE)'
            : upperSignal.includes('KILL') || /killed/i.test(signalStr)
              ? 'Time or Resource Limit Exceeded'
              : signalStr;
      runtimeError = `Runtime Error: ${friendly}`;
    } else if (SIGNAL_EXIT_MAP[exitNum]) {
      const mapped = SIGNAL_EXIT_MAP[exitNum];
      runtimeError = `Runtime Error: ${mapped.label} (${mapped.signal})`;
    }
  }

  return {
    isInfraTransient,
    hasCompilerFailure,
    compilerMsg,
    stdout,
    stderr,
    exitNum,
    signalStr,
    runtimeError,
    executionTimeMs,
  };
}

async function callWandbox(
  language: Language,
  preparedCode: string,
  stdin: string,
  displayFilename: string,
  signal?: AbortSignal
) {
  // Try Wandbox with an 8s budget; if unavailable or overloaded (crun/126), fail over to Godbolt.
  const wbController = new AbortController();
  const wbTimer = setTimeout(() => wbController.abort(), 8000);
  const onParentAbort = () => wbController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const wbResult = await callWandboxOnce(
      language,
      preparedCode,
      stdin,
      displayFilename,
      wbController.signal
    );
    if (!wbResult.isInfraTransient) {
      return wbResult;
    }
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
  } finally {
    clearTimeout(wbTimer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  return callGodbolt(language, preparedCode, stdin, displayFilename, signal);
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({ apiKey });
}

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.get('/api/config', async (_req: Request, res: Response) => {
  const [gccPath, gppPath] = await Promise.all([
    resolveCompiler('gcc'),
    resolveCompiler('g++'),
  ]);
  res.json({
    aiAvailable: Boolean(process.env.GEMINI_API_KEY?.trim()),
    localCompilers: {
      c: Boolean(gccPath),
      cpp: Boolean(gppPath),
    },
  });
});

// Mode A — Live PTY Streaming Terminal (local gcc/g++ + script PTY on Linux)
app.post('/api/terminal/start', async (req: Request, res: Response) => {
  const { language, code } = (req.body ?? {}) as {
    language?: string;
    code?: string;
  };

  if (language !== 'c' && language !== 'cpp') {
    return res.status(400).json({ error: 'Unsupported language.' });
  }
  if (typeof code !== 'string' || code.trim().length === 0) {
    return res.status(400).json({ error: 'Source code cannot be empty.' });
  }
  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    return res.status(400).json({ error: 'Source code exceeds 256 KB limit.' });
  }

  const compilerBinary = language === 'c' ? 'gcc' : 'g++';
  const resolvedCompiler = await resolveCompiler(compilerBinary);

  if (!resolvedCompiler) {
    return res.status(409).json({
      error: 'Local gcc/g++ unavailable; use Mode B cloud compile/run.',
      useCloudCollector: true,
    });
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const sendEvent = (obj: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`${JSON.stringify(obj)}\n`);
    }
  };

  const finishStream = () => {
    if (!res.writableEnded) {
      res.end();
    }
  };

  const preparedCode = prepareSourceCode(language, code);
  const ext = language === 'c' ? 'c' : 'cpp';
  const displayFilename = `main.${ext}`;

  const id = crypto.randomUUID();
  const srcFile = path.join(TMP_DIR, `prog_${id}.${ext}`);
  const outFile = path.join(
    TMP_DIR,
    process.platform === 'win32' ? `out_${id}.exe` : `out_${id}`
  );

  const cleanupFiles = async () => {
    await Promise.allSettled([
      fs.rm(srcFile, { force: true }),
      fs.rm(outFile, { force: true }),
    ]);
  };

  try {
    await Promise.all([
      ensureCompatHeaders(),
      fs.writeFile(srcFile, preparedCode, 'utf8'),
    ]);

    const compileArgs = buildLocalCompileArgs(language, srcFile, outFile);
    const compileResult = await execFileAsync(resolvedCompiler, compileArgs, {
      timeout: COMPILE_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    });

    const compilerStderr = sanitizeCompilerOutput(
      compileResult.stderr,
      srcFile,
      displayFilename
    );

    if (compileResult.error) {
      sendEvent({
        type: 'compile_error',
        errorMessage:
          compilerStderr || compileResult.error.message || 'Compilation failed.',
      });
      await cleanupFiles();
      finishStream();
      return;
    }

    const useScript = await hasScriptBinary();
    // Enforce ulimit -u 32 -v 524288 on Linux to protect shared containers from fork/memory bombs.
    const spawnCmd =
      process.platform !== 'win32'
        ? useScript
          ? 'script'
          : '/bin/sh'
        : outFile;
    const spawnArgs =
      process.platform !== 'win32'
        ? useScript
          ? ['-qefc', `ulimit -u 32 -v 524288 2>/dev/null; stty -echo; exec '${outFile}'`, '/dev/null']
          : ['-c', 'ulimit -u 32 -v 524288 2>/dev/null; exec "$1"', '_', outFile]
        : [];

    const sessionId = crypto.randomUUID();
    const startTime = performance.now();
    const child = spawn(spawnCmd, spawnArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let totalBytes = 0;
    let outputLimitExceeded = false;
    let settled = false;

    const timer = setTimeout(() => {
      const s = activeSessions.get(sessionId);
      if (s) {
        s.timedOut = true;
        killChildProcess(s.child);
      }
    }, TERMINAL_TIMEOUT_MS);

    const session: LocalTerminalSession = {
      kind: 'local',
      child,
      timer,
      killedByUser: false,
      timedOut: false,
      cleanup: cleanupFiles,
    };
    activeSessions.set(sessionId, session);

    sendEvent({
      type: 'session',
      sessionId,
      mode: 'local',
      warnings: compilerStderr,
    });

    const handleChunk = (type: 'stdout' | 'stderr') => (chunk: Buffer) => {
      if (outputLimitExceeded) return;
      if (totalBytes + chunk.length > MAX_OUTPUT_BYTES) {
        const remaining = Math.max(0, MAX_OUTPUT_BYTES - totalBytes);
        if (remaining > 0) {
          const text = chunk
            .subarray(0, remaining)
            .toString('utf8')
            .replace(/\r\n/g, '\n');
          sendEvent({ type, data: text });
        }
        totalBytes = MAX_OUTPUT_BYTES;
        outputLimitExceeded = true;
        killChildProcess(child);
        return;
      }
      totalBytes += chunk.length;
      const text = chunk.toString('utf8').replace(/\r\n/g, '\n');
      sendEvent({ type, data: text });
    };

    child.stdout?.on('data', handleChunk('stdout'));
    child.stderr?.on('data', handleChunk('stderr'));
    child.stdin?.on('error', () => {
      // Ignore EPIPE if process exited before consuming stdin
    });

    const finalize = async (
      code: number | null,
      signal: NodeJS.Signals | null,
      errMsg?: string
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeSessions.delete(sessionId);

      const executionTimeMs = Math.max(
        1,
        Math.round(performance.now() - startTime)
      );

      const runtimeError =
        errMsg ||
        classifyExit(code, signal, {
          killedByUser: session.killedByUser,
          timedOut: session.timedOut,
          outputLimitExceeded,
        });

      sendEvent({
        type: 'exit',
        code,
        signal,
        runtimeError,
        executionTimeMs,
      });

      await cleanupFiles();
      finishStream();
    };

    child.on('error', (err) => {
      void finalize(null, null, `Execution failed: ${err.message}`);
    });

    child.on('close', (code, signal) => {
      void finalize(code, signal);
    });

    res.on('close', () => {
      if (!settled && !res.writableFinished) {
        session.killedByUser = true;
        killChildProcess(child);
      }
    });
  } catch (err) {
    console.error('Terminal start error:', err);
    await cleanupFiles();
    sendEvent({
      type: 'exit',
      code: 1,
      signal: null,
      runtimeError: 'Internal server error starting terminal session.',
      executionTimeMs: null,
    });
    finishStream();
  }
});

app.post('/api/terminal/input', (req: Request, res: Response) => {
  const { sessionId, data } = (req.body ?? {}) as {
    sessionId?: string;
    data?: string;
  };

  if (!sessionId || typeof data !== 'string') {
    return res.status(400).json({ error: 'sessionId and data are required.' });
  }

  const session = activeSessions.get(sessionId);
  if (!session) {
    return res
      .status(404)
      .json({ error: 'Terminal session not found or already ended.' });
  }

  if (session.child.stdin && !session.child.stdin.destroyed) {
    session.child.stdin.write(data);
  }
  return res.json({ ok: true });
});

app.post('/api/terminal/kill', (req: Request, res: Response) => {
  const { sessionId } = (req.body ?? {}) as { sessionId?: string };
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required.' });
  }

  const session = activeSessions.get(sessionId);
  if (!session) {
    return res.json({ ok: true, alreadyEnded: true });
  }

  session.killedByUser = true;
  killChildProcess(session.child);
  return res.json({ ok: true });
});

// Mode B & single-shot compile/run endpoint (supports checkOnly + complete stdin)
app.post('/api/compile', async (req: Request, res: Response) => {
  const { language, code, stdin, checkOnly } = (req.body ?? {}) as {
    language?: string;
    code?: string;
    stdin?: string;
    checkOnly?: boolean;
  };
  const isCheckOnly = Boolean(checkOnly);

  if (language !== 'c' && language !== 'cpp') {
    return res.status(400).json({
      status: 'compile_error',
      errorMessage: 'Unsupported language. Expected "c" or "cpp".',
    });
  }

  if (typeof code !== 'string' || code.trim().length === 0) {
    return res.status(400).json({
      status: 'compile_error',
      errorMessage: 'Source code cannot be empty.',
    });
  }

  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    return res.status(400).json({
      status: 'compile_error',
      errorMessage: 'Source code exceeds the 256 KB limit.',
    });
  }

  const rawStdin = typeof stdin === 'string' ? stdin : '';
  if (Buffer.byteLength(rawStdin, 'utf8') > MAX_STDIN_BYTES) {
    return res.status(400).json({
      status: 'compile_error',
      errorMessage: 'Standard input exceeds the 1 MB limit.',
    });
  }

  const normalizedStdin =
    rawStdin.length > 0 && !rawStdin.endsWith('\n')
      ? `${rawStdin}\n`
      : rawStdin;

  const preparedCode = prepareSourceCode(language, code);
  const ext = language === 'c' ? 'c' : 'cpp';
  const displayFilename = `main.${ext}`;
  const compilerBinary = language === 'c' ? 'gcc' : 'g++';

  const resolvedCompiler = await resolveCompiler(compilerBinary);

  if (!resolvedCompiler) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40000);
    try {
      const wandbox = await callWandbox(
        language,
        preparedCode,
        normalizedStdin,
        displayFilename,
        controller.signal
      );
      if (wandbox.hasCompilerFailure) {
        return res.json({
          status: 'compile_error',
          compilerBackend: 'cloud',
          stdout: '',
          stderr: wandbox.compilerMsg || 'Compilation failed.',
          warnings: '',
          errorMessage: wandbox.compilerMsg || 'Compilation failed.',
          executionTimeMs: null,
        });
      }
      if (isCheckOnly) {
        return res.json({
          status: 'compiled',
          compilerBackend: 'cloud',
          warnings: wandbox.compilerMsg,
        });
      }
      if (wandbox.runtimeError) {
        return res.json({
          status: 'runtime_error',
          compilerBackend: 'cloud',
          stdout: wandbox.stdout,
          stderr: wandbox.stderr,
          warnings: wandbox.compilerMsg,
          errorMessage: wandbox.runtimeError,
          executionTimeMs: wandbox.executionTimeMs,
        });
      }
      return res.json({
        status: 'success',
        compilerBackend: 'cloud',
        stdout: wandbox.stdout,
        stderr: wandbox.stderr,
        warnings: wandbox.compilerMsg,
        errorMessage: '',
        executionTimeMs: wandbox.executionTimeMs,
      });
    } catch (cloudErr) {
      console.error('Cloud fallback error:', cloudErr);
      return res.status(502).json({
        status: 'runtime_error',
        compilerBackend: 'cloud',
        stdout: '',
        stderr: '',
        warnings: '',
        errorMessage:
          'Local gcc/g++ was not found and the cloud fallback compiler could not be reached.',
        executionTimeMs: null,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const id = crypto.randomUUID();
  const srcFile = path.join(TMP_DIR, `prog_${id}.${ext}`);
  const inFile = path.join(TMP_DIR, `in_${id}.txt`);
  const outFile = path.join(
    TMP_DIR,
    process.platform === 'win32' ? `out_${id}.exe` : `out_${id}`
  );

  try {
    await Promise.all([
      ensureCompatHeaders(),
      fs.writeFile(srcFile, preparedCode, 'utf8'),
      fs.writeFile(inFile, normalizedStdin, 'utf8'),
    ]);

    const compileArgs = buildLocalCompileArgs(language, srcFile, outFile);
    const compileResult = await execFileAsync(resolvedCompiler, compileArgs, {
      timeout: COMPILE_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    });

    const compilerStderr = sanitizeCompilerOutput(
      compileResult.stderr,
      srcFile,
      displayFilename
    );

    if (compileResult.error) {
      const fallbackMessage =
        compilerStderr || compileResult.error.message || 'Compilation failed.';
      return res.json({
        status: 'compile_error',
        compilerBackend: 'local',
        stdout: '',
        stderr: fallbackMessage,
        warnings: '',
        errorMessage: fallbackMessage,
        executionTimeMs: null,
      });
    }

    if (isCheckOnly) {
      return res.json({
        status: 'compiled',
        compilerBackend: 'local',
        warnings: compilerStderr,
      });
    }

    const startTime = performance.now();
    const inFd = fsSync.openSync(inFile, 'r');
    const execCmd = process.platform !== 'win32' ? '/bin/sh' : outFile;
    const execArgs =
      process.platform !== 'win32'
        ? ['-c', 'ulimit -u 32 -v 524288 2>/dev/null; exec "$1"', '_', outFile]
        : [];
    const child = spawn(execCmd, execArgs, {
      stdio: [inFd, 'pipe', 'pipe'],
      timeout: RUN_TIMEOUT_MS,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let totalBytes = 0;
    let outputLimitExceeded = false;

    const runResult = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      killed: boolean;
      spawnErr: Error | null;
    }>((resolve) => {
      const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
        if (outputLimitExceeded) return;
        if (totalBytes + chunk.length > MAX_OUTPUT_BYTES) {
          const rem = Math.max(0, MAX_OUTPUT_BYTES - totalBytes);
          if (rem > 0) chunks.push(chunk.subarray(0, rem));
          totalBytes = MAX_OUTPUT_BYTES;
          outputLimitExceeded = true;
          killChildProcess(child);
          return;
        }
        totalBytes += chunk.length;
        chunks.push(chunk);
      };
      child.stdout?.on('data', collect(stdoutChunks));
      child.stderr?.on('data', collect(stderrChunks));
      child.on('error', (err) =>
        resolve({ code: null, signal: null, killed: child.killed, spawnErr: err })
      );
      child.on('close', (code, signal) =>
        resolve({ code, signal, killed: child.killed, spawnErr: null })
      );
    });

    try {
      fsSync.closeSync(inFd);
    } catch {
      // ignore
    }

    const executionTimeMs = Math.max(1, Math.round(performance.now() - startTime));
    const stdout = Buffer.concat(stdoutChunks).toString('utf8');
    const stderr = Buffer.concat(stderrChunks).toString('utf8');

    const runtimeError = runResult.spawnErr
      ? `Execution failed: ${runResult.spawnErr.message}`
      : classifyExit(runResult.code, runResult.signal, {
          timedOut: runResult.killed && runResult.signal === 'SIGTERM',
          outputLimitExceeded,
        });

    if (runtimeError) {
      return res.json({
        status: 'runtime_error',
        compilerBackend: 'local',
        stdout,
        stderr,
        warnings: compilerStderr,
        errorMessage: runtimeError,
        executionTimeMs,
      });
    }

    return res.json({
      status: 'success',
      compilerBackend: 'local',
      stdout,
      stderr,
      warnings: compilerStderr,
      errorMessage: '',
      executionTimeMs,
    });
  } catch (err) {
    console.error('Unexpected compiler engine failure:', err);
    return res.status(500).json({
      status: 'runtime_error',
      errorMessage: 'Internal server error while processing your request.',
      stdout: '',
      stderr: '',
      executionTimeMs: null,
    });
  } finally {
    await Promise.allSettled([
      fs.rm(srcFile, { force: true }),
      fs.rm(inFile, { force: true }),
      fs.rm(outFile, { force: true }),
    ]);
  }
});

app.post('/api/ai-assist', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error:
        'AI Lab is unavailable because GEMINI_API_KEY is not configured on the server.',
    });
  }

  const { mode, tone, language, code, stdin, errorOutput } = (req.body ??
    {}) as {
    mode?: string;
    tone?: string;
    language?: string;
    code?: string;
    stdin?: string;
    errorOutput?: string;
  };

  const validModes: AiMode[] = [
    'error_doctor',
    'xray_trace',
    'old_modern',
    'boss_challenge',
  ];
  const selectedMode: AiMode = validModes.includes(mode as AiMode)
    ? (mode as AiMode)
    : 'error_doctor';
  const selectedTone: AiTone = tone === 'desi' ? 'desi' : 'pro';
  const langLabel =
    language === 'c' ? 'C (GNU17 / GCC)' : 'C++ (GNU++20 / G++)';

  const toneDirective =
    selectedTone === 'desi'
      ? 'Speak in witty, encouraging Romanized Hindi ("Desi Coding Bhaiya" style, e.g., "Arre bhai", "Scene sorted hai", light friendly roast + clear technical insight). Keep code and technical identifiers in English.'
      : 'Speak as a crisp, helpful senior systems engineer: clear, concise, practical, and encouraging.';

  const modeDirectives: Record<AiMode, string> = {
    error_doctor:
      'Diagnose the compilation or runtime bug with exact line numbers, explain why it happens, and provide the complete fixed source code in patchedCode. Put "" for sampleStdin unless stdin is specifically needed.',
    xray_trace:
      'Perform a clear step-by-step dry run (X-Ray Trace) of variables, loop iterations, conditionals, and memory/pointers for the provided code and stdin. Set patchedCode to "" unless a tiny fix is critical, and sampleStdin to "".',
    old_modern:
      'If the code uses legacy Turbo C/C++ idioms (void main, conio.h, dos.h, iostream.h, gets), convert it cleanly to modern C17 or C++20 in patchedCode. If it is already modern, refactor/optimize it cleanly and explain the improvements. Set sampleStdin to "" unless helpful.',
    boss_challenge: `Generate a fun, bite-sized ${langLabel} coding challenge suitable for students. Describe the problem clearly in reply, put runnable starter code with TODO comments in patchedCode, and put matching sample stdin input in sampleStdin.`,
  };

  try {
    // Using gemini-4-hydrogen (current fast balanced Gemini model replacing legacy gemini-2.5-flash).
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction: [
        'You are the AI Lab Co-Pilot inside Sandip CPP Studio, an online C/C++ IDE for students.',
        toneDirective,
        modeDirectives[selectedMode],
        'Always return valid JSON matching the requested schema with keys: title, reply, patchedCode, sampleStdin.',
      ].join(' '),
      input: [
        `Action Mode: ${selectedMode}`,
        `Language: ${langLabel}`,
        '',
        'Source Code:',
        typeof code === 'string' ? code.slice(0, 8000) : '',
        '',
        'Current Stdin:',
        typeof stdin === 'string' ? stdin.slice(0, 2000) : '',
        '',
        'Error / Console Output:',
        typeof errorOutput === 'string' ? errorOutput.slice(0, 4000) : '',
      ].join('\n'),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            reply: { type: 'string' },
            patchedCode: { type: 'string' },
            sampleStdin: { type: 'string' },
          },
          required: ['title', 'reply', 'patchedCode', 'sampleStdin'],
        },
      },
      generation_config: {
        max_output_tokens: 900,
      },
    });

    const rawText = interaction.output_text?.trim() || '';
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = {
        title: 'AI Lab Response',
        reply: rawText || 'No response generated.',
        patchedCode: '',
        sampleStdin: '',
      };
    }

    return res.json({
      title: typeof parsed.title === 'string' ? parsed.title : 'AI Lab',
      reply: typeof parsed.reply === 'string' ? parsed.reply : '',
      patchedCode:
        typeof parsed.patchedCode === 'string' ? parsed.patchedCode : '',
      sampleStdin:
        typeof parsed.sampleStdin === 'string' ? parsed.sampleStdin : '',
    });
  } catch (err) {
    console.error('AI Lab Gemini API error:', err);
    return res.status(502).json({
      error: 'Failed to contact the AI Lab service.',
    });
  }
});

app.post('/api/explain', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error:
        'Error explanation is unavailable because GEMINI_API_KEY is not configured.',
    });
  }

  const { language, code, errorOutput, errorKind } = (req.body ?? {}) as {
    language?: string;
    code?: string;
    errorOutput?: string;
    errorKind?: string;
  };

  if (typeof errorOutput !== 'string' || !errorOutput.trim()) {
    return res.status(400).json({
      error: 'An error message is required to generate an explanation.',
    });
  }

  const langLabel = language === 'c' ? 'C (GNU17 / GCC)' : 'C++ (GNU++20 / G++)';

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are a concise, patient programming tutor helping a student understand a C or C++ compiler or runtime error. Respond in 2 to 3 plain, beginner-friendly sentences explaining what caused the error and how to fix it.',
      input: [
        `Language: ${langLabel}`,
        `Error Category: ${errorKind === 'runtime_error' ? 'Runtime Error' : 'Compilation Error'}`,
        '',
        'Source Code:',
        typeof code === 'string' ? code.slice(0, 8000) : '',
        '',
        'Error Output:',
        errorOutput.slice(0, 4000),
      ].join('\n'),
      store: false,
      generation_config: {
        max_output_tokens: 240,
      },
    });

    return res.json({
      explanation:
        interaction.output_text?.trim() || 'Unable to generate explanation.',
    });
  } catch (err) {
    console.error('Gemini API error:', err);
    return res.status(502).json({
      error: 'Failed to contact the error explanation service.',
    });
  }
});

const distDir = path.join(__dirname, 'dist');
const isProd = process.env.NODE_ENV === 'production';
if (isProd || fsSync.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) {
      return next();
    }
    return res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Sandip CPP Studio server listening on port ${PORT}`);
});
