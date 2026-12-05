export interface BrowserCompileResponse {
  status: 'compiled' | 'success' | 'compile_error' | 'runtime_error';
  compilerBackend: 'cloud';
  stdout?: string;
  stderr?: string;
  warnings?: string;
  errorMessage?: string;
  executionTimeMs?: number | null;
}

interface WandboxApiResponse {
  status?: string;
  signal?: string;
  compiler_error?: string;
  compiler_message?: string;
  program_output?: string;
  program_error?: string;
}

interface GodboltLine {
  text: string;
}

interface GodboltApiResponse {
  code?: number;
  didExecute?: boolean;
  stdout?: GodboltLine[];
  stderr?: GodboltLine[];
  buildResult?: {
    code?: number;
    timedOut?: boolean;
    stderr?: GodboltLine[];
  };
}

const WANDBOX_URL = 'https://wandbox.org/api/compile.json';
const GODBOLT_BASE = 'https://godbolt.org/api/compiler';

const SIGNAL_EXIT_MAP: Record<number, string> = {
  132: 'Runtime Error: Illegal Instruction (SIGILL)',
  134: 'Runtime Error: Aborted (SIGABRT)',
  135: 'Runtime Error: Bus Error (SIGBUS)',
  136: 'Runtime Error: Floating Point Exception (SIGFPE)',
  137: 'Runtime Error: Killed (SIGKILL)',
  139: 'Runtime Error: Segmentation Fault (SIGSEGV)',
};

export function applyBrowserLegacyShims(
  language: 'c' | 'cpp',
  rawCode: string
): string {
  let code = rawCode
    .replace(/^[ \t]*#[ \t]*include[ \t]*[<"](?:conio|dos)\.h[>"][ \t]*\r?\n?/gm, '')
    .replace(/^[ \t]*#[ \t]*include[ \t]*[<"]alloc\.h[>"]/gm, '#include <stdlib.h>')
    .replace(/\bclrscr\s*\(\s*\)\s*;?/g, '')
    .replace(/^[ \t]*(?:getch|getche)\s*\(\s*\)\s*;[ \t]*\r?\n?/gm, '')
    .replace(/\b(?:getch|getche)\s*\(\s*\)/g, '0');

  if (language === 'cpp') {
    code = code
      .replace(
        /^[ \t]*#[ \t]*include[ \t]*[<"]iostream\.h[>"]/gm,
        '#include <iostream>\nusing namespace std;'
      )
      .replace(
        /^[ \t]*#[ \t]*include[ \t]*[<"]iomanip\.h[>"]/gm,
        '#include <iomanip>\nusing namespace std;'
      )
      .replace(
        /^[ \t]*#[ \t]*include[ \t]*[<"]fstream\.h[>"]/gm,
        '#include <fstream>\nusing namespace std;'
      )
      .replace(/\bvoid([ \t]+)main([ \t]*\()/g, 'int$1main$2');
  }

  return code;
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

async function runViaWandboxDirect(
  language: 'c' | 'cpp',
  shimmedCode: string,
  stdin: string,
  displayFilename: string,
  checkOnly: boolean,
  signal?: AbortSignal
): Promise<BrowserCompileResponse & { isInfraTransient?: boolean }> {
  // Wandbox uses "gcc-head-c" for C and "gcc-head" for C++
  const compiler = language === 'c' ? 'gcc-head-c' : 'gcc-head';
  const compilerOptionRaw =
    language === 'c' ? '-std=gnu17\n-lm' : '-std=gnu++20\n-fpermissive';

  const startTime = performance.now();
  const res = await fetch(WANDBOX_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      compiler,
      code: shimmedCode,
      stdin,
      'compiler-option-raw': compilerOptionRaw,
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(`Wandbox HTTP ${res.status}`);
  }

  const data = (await res.json()) as WandboxApiResponse;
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

  if (isInfraTransient) {
    return {
      status: 'runtime_error',
      compilerBackend: 'cloud',
      isInfraTransient: true,
      errorMessage: compilerMsg || stderr || 'Wandbox temporarily busy.',
    };
  }

  const hasCompilerFailure =
    Boolean(data.compiler_error && data.compiler_error.trim()) ||
    (!stdout &&
      !stderr &&
      !signalStr &&
      exitNum !== 0 &&
      /\berror:|fatal error:|undefined reference|ld returned/i.test(compilerMsg));

  if (hasCompilerFailure) {
    return {
      status: 'compile_error',
      compilerBackend: 'cloud',
      stdout: '',
      stderr: compilerMsg || 'Compilation failed.',
      warnings: '',
      errorMessage: compilerMsg || 'Compilation failed.',
      executionTimeMs: null,
    };
  }

  if (checkOnly) {
    return {
      status: 'compiled',
      compilerBackend: 'cloud',
      warnings: compilerMsg,
    };
  }

  if (signalStr) {
    return {
      status: 'runtime_error',
      compilerBackend: 'cloud',
      stdout,
      stderr,
      warnings: compilerMsg,
      errorMessage: `Runtime Error: ${signalStr}`,
      executionTimeMs,
    };
  }

  if (SIGNAL_EXIT_MAP[exitNum]) {
    return {
      status: 'runtime_error',
      compilerBackend: 'cloud',
      stdout,
      stderr,
      warnings: compilerMsg,
      errorMessage: SIGNAL_EXIT_MAP[exitNum],
      executionTimeMs,
    };
  }

  return {
    status: 'success',
    compilerBackend: 'cloud',
    stdout,
    stderr,
    warnings: compilerMsg,
    errorMessage: '',
    executionTimeMs,
  };
}

async function runViaGodboltDirect(
  language: 'c' | 'cpp',
  shimmedCode: string,
  stdin: string,
  displayFilename: string,
  checkOnly: boolean,
  signal?: AbortSignal
): Promise<BrowserCompileResponse> {
  const compilerId = language === 'c' ? 'cg132' : 'g132';
  const userArguments =
    language === 'c'
      ? '-std=gnu17 -O2 -fno-diagnostics-color -lm'
      : '-std=gnu++20 -O2 -fpermissive -fno-diagnostics-color';

  const startTime = performance.now();
  const res = await fetch(`${GODBOLT_BASE}/${compilerId}/compile`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      source: shimmedCode,
      options: {
        userArguments,
        executeParameters: { args: '', stdin },
        compilerOptions: { executorRequest: true },
      },
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(`Godbolt HTTP ${res.status}`);
  }

  const data = (await res.json()) as GodboltApiResponse;
  const executionTimeMs = Math.max(
    1,
    Math.round(performance.now() - startTime)
  );

  const buildCode = data.buildResult?.code ?? 0;
  const buildMsgs = (data.buildResult?.stderr ?? [])
    .map((l) => stripAnsi(l.text))
    .join('\n')
    .replace(/<source>/g, displayFilename);

  if (buildCode !== 0 || data.didExecute === false) {
    return {
      status: 'compile_error',
      compilerBackend: 'cloud',
      stdout: '',
      stderr: buildMsgs || 'Compilation failed.',
      warnings: '',
      errorMessage: buildMsgs || 'Compilation failed.',
      executionTimeMs: null,
    };
  }

  if (checkOnly) {
    return {
      status: 'compiled',
      compilerBackend: 'cloud',
      warnings: buildMsgs,
    };
  }

  const stdout = (data.stdout ?? []).map((l) => l.text).join('\n');
  const stderr = (data.stderr ?? []).map((l) => l.text).join('\n');
  const exitNum = typeof data.code === 'number' ? data.code : 0;

  if (data.buildResult?.timedOut) {
    return {
      status: 'runtime_error',
      compilerBackend: 'cloud',
      stdout,
      stderr,
      warnings: buildMsgs,
      errorMessage: 'Time Limit Exceeded: Program terminated.',
      executionTimeMs,
    };
  }

  if (SIGNAL_EXIT_MAP[exitNum]) {
    return {
      status: 'runtime_error',
      compilerBackend: 'cloud',
      stdout,
      stderr,
      warnings: buildMsgs,
      errorMessage: SIGNAL_EXIT_MAP[exitNum],
      executionTimeMs,
    };
  }

  if (/Program terminated with signal/i.test(stderr)) {
    return {
      status: 'runtime_error',
      compilerBackend: 'cloud',
      stdout,
      stderr,
      warnings: buildMsgs,
      errorMessage: `Runtime Error: ${stderr.trim()}`,
      executionTimeMs,
    };
  }

  return {
    status: 'success',
    compilerBackend: 'cloud',
    stdout,
    stderr,
    warnings: buildMsgs,
    errorMessage: '',
    executionTimeMs,
  };
}

export async function compileDirectInBrowser(
  params: {
    language: 'c' | 'cpp';
    code: string;
    stdin?: string;
    checkOnly?: boolean;
  },
  signal?: AbortSignal
): Promise<BrowserCompileResponse> {
  const { language, code, stdin = '', checkOnly = false } = params;
  const displayFilename = language === 'c' ? 'main.c' : 'main.cpp';
  const shimmedCode = applyBrowserLegacyShims(language, code);
  const normalizedStdin =
    stdin.length > 0 && !stdin.endsWith('\n') ? `${stdin}\n` : stdin;

  // Try Wandbox directly from browser first (8s budget); fall back to Godbolt if overloaded/unreachable.
  const wbController = new AbortController();
  const wbTimer = setTimeout(() => wbController.abort(), 8000);
  const onParentAbort = () => wbController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const wb = await runViaWandboxDirect(
      language,
      shimmedCode,
      normalizedStdin,
      displayFilename,
      checkOnly,
      wbController.signal
    );
    if (!wb.isInfraTransient) {
      return wb;
    }
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
  } finally {
    clearTimeout(wbTimer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  return runViaGodboltDirect(
    language,
    shimmedCode,
    normalizedStdin,
    displayFilename,
    checkOnly,
    signal
  );
}
