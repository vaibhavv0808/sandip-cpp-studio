export interface InputExpectation {
  expectedCount: number;
  lineOriented: boolean;
}

/**
 * Strips single-line comments, multi-line comments, and string/char literals
 * in a single left-to-right pass so text inside strings or comments never
 * triggers false input detection.
 */
export function stripCommentsAndLiterals(rawCode: string): string {
  return rawCode.replace(
    /\/\*[\s\S]*?\*\/|\/\/.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    ' '
  );
}

/**
 * Strips only comments while preserving string/char literals verbatim.
 */
function stripCommentsOnly(rawCode: string): string {
  return rawCode.replace(
    /\/\*[\s\S]*?\*\/|\/\/.*|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g,
    (match, literal) => (literal ? match : ' ')
  );
}

function unescapeCString(raw: string): string {
  const escapes: Record<string, string> = {
    n: '\n',
    t: '\t',
    r: '\r',
    '"': '"',
    '\\': '\\',
  };
  return raw.replace(/\\([ntr"\\])/g, (_, ch: string) => escapes[ch] ?? ch);
}

export function codeRequiresInput(rawCode: string): boolean {
  const stripped = stripCommentsAndLiterals(rawCode);
  return (
    /\b(scanf|fscanf|gets|fgets|getchar|getc|fgetc|getline)\s*\(/.test(stripped) ||
    /\b(?:std\s*::\s*)?cin\b/.test(stripped)
  );
}

/**
 * Extracts the prompt string printed immediately before the first input call
 * (from a preceding printf("...") or cout << "..."), or "" if none is found.
 */
export function extractFirstPrompt(rawCode: string): string {
  const withoutComments = stripCommentsOnly(rawCode);
  const scanner =
    /\/\*[\s\S]*?\*\/|\/\/.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:scanf|fscanf|gets|fgets|getchar|getc|fgetc|getline)\s*\(|\b(?:std\s*::\s*)?cin\b/g;

  let firstInputIdx = -1;
  let match: RegExpExecArray | null;
  while ((match = scanner.exec(withoutComments)) !== null) {
    const token = match[0];
    if (token.startsWith('"') || token.startsWith("'")) {
      continue;
    }
    firstInputIdx = match.index;
    break;
  }

  if (firstInputIdx <= 0) {
    return '';
  }

  const prefix = withoutComments.slice(0, firstInputIdx);
  const promptRe =
    /(?:\bprintf\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"|\b(?:std\s*::\s*)?cout\s*(?:<<\s*[^;]*?)?<<\s*"([^"\\]*(?:\\.[^"\\]*)*)")/g;

  let lastLiteral = '';
  let pMatch: RegExpExecArray | null;
  while ((pMatch = promptRe.exec(prefix)) !== null) {
    const rawLit = pMatch[1] ?? pMatch[2] ?? '';
    if (rawLit) {
      lastLiteral = rawLit;
    }
  }

  if (!lastLiteral) {
    return '';
  }

  // Skip format-string printf templates containing conversion specifiers like %d/%s
  if (/(?:^|[^%])%(?:\*|[0-9.*\-+#hlLjzt])*[diuoxXfFeEgGaAcspn\[]/.test(lastLiteral)) {
    return '';
  }

  return unescapeCString(lastLiteral);
}

/**
 * Estimates how many inputs the program expects before running, and whether
 * input is line-oriented (gets/fgets/getline) vs whitespace-token-oriented.
 */
export function analyzeInputExpectation(rawCode: string): InputExpectation {
  const withoutComments = stripCommentsOnly(rawCode);
  const stripped = stripCommentsAndLiterals(rawCode);

  // 1. Count scanf / fscanf format specifiers (excluding %% and %*)
  let scanfCount = 0;
  const scanfRe =
    /\b(?:f?scanf)\s*\((?:[^,"]*,\s*)?"([^"\\]*(?:\\.[^"\\]*)*)"/g;
  let sMatch: RegExpExecArray | null;
  while ((sMatch = scanfRe.exec(withoutComments)) !== null) {
    const fmt = (sMatch[1] ?? '').replace(/%%/g, '');
    const specs = fmt.match(
      /%(?!\*)(?:[0-9hlLjzt]*)(?:\[[^\]]*\]|[diuoxXfFeEgGaAcspn])/g
    );
    scanfCount += specs ? specs.length : 1;
  }

  // 2. Count >> extractions chained on cin / std::cin
  let cinCount = 0;
  const cinStmtRe = /\b(?:std\s*::\s*)?cin\b[^;)]*/g;
  let cMatch: RegExpExecArray | null;
  while ((cMatch = cinStmtRe.exec(stripped)) !== null) {
    const ops = cMatch[0].match(/>>/g);
    if (ops) {
      cinCount += ops.length;
    }
  }

  // 3. Count gets / fgets / getline / getchar / getc / fgetc calls
  const lineCalls = stripped.match(/\b(?:gets|fgets|getline)\s*\(/g) ?? [];
  const charCalls = stripped.match(/\b(?:getchar|getc|fgetc)\s*\(/g) ?? [];
  const otherCount = lineCalls.length + charCalls.length;

  const lineOriented =
    lineCalls.length > 0 && scanfCount === 0 && cinCount === 0;

  return {
    expectedCount: Math.max(1, scanfCount + cinCount + otherCount),
    lineOriented,
  };
}
