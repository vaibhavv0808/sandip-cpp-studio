import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  HighlightStyle,
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { cpp } from '@codemirror/lang-cpp';
import {
  Completion,
  CompletionContext,
  CompletionResult,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';

export interface CodeEditorHandle {
  insertSnippet: (snippet: string) => void;
}

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  filename: string;
  theme: 'dark' | 'light';
  language: 'c' | 'cpp';
  zenMode?: boolean;
}

const SNIPPETS: Array<{ label: string; c: string; cpp: string }> = [
  {
    label: 'printf',
    c: 'printf("Value: %d\\n", x);',
    cpp: 'printf("Value: %d\\n", x);',
  },
  {
    label: 'scanf',
    c: 'scanf("%d", &x);',
    cpp: 'scanf("%d", &x);',
  },
  {
    label: 'for',
    c: 'for (int i = 0; i < n; i++) {\n    \n}',
    cpp: 'for (int i = 0; i < n; i++) {\n    \n}',
  },
  {
    label: 'array',
    c: 'int arr[5] = {10, 20, 30, 40, 50};',
    cpp: 'int arr[5] = {10, 20, 30, 40, 50};',
  },
  {
    label: 'vector',
    c: 'int *vec = malloc(n * sizeof(int));',
    cpp: 'std::vector<int> vec = {1, 2, 3, 4, 5};',
  },
  {
    label: 'cout/cin',
    c: 'printf("Enter value: ");\nscanf("%d", &x);',
    cpp: 'std::cout << "Enter value: ";\nstd::cin >> x;',
  },
];

const INCLUDE_COMPLETIONS: Completion[] = [
  { label: '#include <stdio.h>', type: 'keyword', detail: 'Standard I/O (C)', boost: 95 },
  { label: '#include <stdlib.h>', type: 'keyword', detail: 'Standard Library (C)', boost: 85 },
  { label: '#include <string.h>', type: 'keyword', detail: 'C Strings', boost: 80 },
  { label: '#include <math.h>', type: 'keyword', detail: 'Math Functions (C)', boost: 80 },
  { label: '#include <stdbool.h>', type: 'keyword', detail: 'Boolean Type (C)', boost: 70 },
  { label: '#include <iostream>', type: 'keyword', detail: 'Stream I/O (C++)', boost: 95 },
  { label: '#include <vector>', type: 'keyword', detail: 'Dynamic Array (C++)', boost: 90 },
  { label: '#include <string>', type: 'keyword', detail: 'std::string (C++)', boost: 88 },
  { label: '#include <algorithm>', type: 'keyword', detail: 'STL Algorithms (C++)', boost: 82 },
  { label: '#include <cmath>', type: 'keyword', detail: 'Math Functions (C++)', boost: 78 },
  { label: '#define', type: 'keyword', detail: 'Preprocessor macro', boost: 65 },
];

const IDENTIFIER_COMPLETIONS: Completion[] = [
  { label: 'printf', type: 'function', detail: 'int printf(const char *fmt, ...)', boost: 95 },
  { label: 'scanf', type: 'function', detail: 'int scanf(const char *fmt, ...)', boost: 94 },
  { label: 'cout', type: 'variable', detail: 'std::cout output stream', boost: 95 },
  { label: 'cin', type: 'variable', detail: 'std::cin input stream', boost: 94 },
  { label: 'endl', type: 'variable', detail: 'std::endl newline & flush', boost: 82 },
  { label: 'vector', type: 'type', detail: 'std::vector<T>', boost: 92 },
  { label: 'string', type: 'type', detail: 'std::string', boost: 92 },
  { label: 'return 0;', type: 'keyword', detail: 'Return success from main', boost: 93 },
  { label: 'using namespace std;', type: 'keyword', detail: 'Import std namespace', boost: 85 },
  { label: 'main', type: 'function', detail: 'Program entry point', boost: 84 },
  { label: 'int', type: 'type', detail: '32-bit integer type', boost: 80 },
  { label: 'double', type: 'type', detail: 'Double-precision float', boost: 78 },
  { label: 'float', type: 'type', detail: 'Single-precision float', boost: 76 },
  { label: 'char', type: 'type', detail: 'Character type', boost: 76 },
  { label: 'void', type: 'type', detail: 'Empty type', boost: 75 },
  { label: 'bool', type: 'type', detail: 'Boolean type', boost: 75 },
  { label: 'size_t', type: 'type', detail: 'Unsigned size type', boost: 72 },
  { label: 'for', type: 'keyword', detail: 'Loop statement', boost: 80 },
  { label: 'while', type: 'keyword', detail: 'While loop statement', boost: 80 },
  { label: 'if', type: 'keyword', detail: 'Conditional branch', boost: 80 },
  { label: 'else', type: 'keyword', detail: 'Fallback branch', boost: 78 },
  { label: 'switch', type: 'keyword', detail: 'Multi-branch statement', boost: 72 },
  { label: 'struct', type: 'keyword', detail: 'Structure definition', boost: 74 },
  { label: 'const', type: 'keyword', detail: 'Constant qualifier', boost: 74 },
  { label: 'nullptr', type: 'keyword', detail: 'Null pointer literal', boost: 75 },
  { label: 'sizeof', type: 'keyword', detail: 'Size in bytes operator', boost: 74 },
  { label: 'malloc', type: 'function', detail: 'void* malloc(size_t size)', boost: 70 },
  { label: 'free', type: 'function', detail: 'void free(void *ptr)', boost: 70 },
  { label: 'sqrt', type: 'function', detail: 'double sqrt(double x)', boost: 72 },
  { label: 'pow', type: 'function', detail: 'double pow(double base, double exp)', boost: 72 },
  { label: 'sort', type: 'function', detail: 'std::sort(begin, end)', boost: 74 },
];

function createCppCompletions(language: 'c' | 'cpp') {
  return (context: CompletionContext): CompletionResult | null => {
    const includeMatch = context.matchBefore(/#include\s*<?[a-zA-Z0-9_./]*|#[a-zA-Z]*/);
    if (includeMatch) {
      const options = INCLUDE_COMPLETIONS.map((item) => {
        const isCppHeader =
          item.label.includes('iostream') ||
          item.label.includes('vector') ||
          item.label.includes('string>') ||
          item.label.includes('algorithm') ||
          item.label.includes('cmath');
        const boostDelta =
          language === 'c' ? (isCppHeader ? -15 : 5) : isCppHeader ? 5 : -10;
        return { ...item, boost: (item.boost ?? 50) + boostDelta };
      });
      return {
        from: includeMatch.from,
        options,
        validFor: /^#include\s*<?[a-zA-Z0-9_./]*$|^#[a-zA-Z]*$/,
      };
    }

    const wordMatch = context.matchBefore(/[a-zA-Z_][a-zA-Z0-9_]*/);
    if (!wordMatch) return null;
    if (wordMatch.from === wordMatch.to && !context.explicit) return null;

    const options = IDENTIFIER_COMPLETIONS.map((item) => {
      const isCppOnly =
        item.label === 'cout' ||
        item.label === 'cin' ||
        item.label === 'endl' ||
        item.label === 'vector' ||
        item.label === 'string' ||
        item.label === 'using namespace std;' ||
        item.label === 'nullptr' ||
        item.label === 'sort';
      const boostDelta =
        language === 'c' ? (isCppOnly ? -20 : 4) : isCppOnly ? 4 : 0;
      return { ...item, boost: (item.boost ?? 50) + boostDelta };
    });

    return {
      from: wordMatch.from,
      options,
      validFor: /^[a-zA-Z_][a-zA-Z0-9_]*$/,
    };
  };
}

const vsCodeDarkHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#6A9955', fontStyle: 'italic' },
  { tag: tags.lineComment, color: '#6A9955', fontStyle: 'italic' },
  { tag: tags.blockComment, color: '#6A9955', fontStyle: 'italic' },
  { tag: tags.processingInstruction, color: '#BB9AF7' },
  { tag: tags.meta, color: '#C0CAF5' },
  { tag: tags.controlKeyword, color: '#BB9AF7' },
  { tag: tags.definitionKeyword, color: '#7AA2F7' },
  { tag: tags.keyword, color: '#7AA2F7' },
  { tag: tags.modifier, color: '#7AA2F7' },
  { tag: tags.operatorKeyword, color: '#7AA2F7' },
  { tag: tags.null, color: '#FF9E64' },
  { tag: tags.bool, color: '#FF9E64' },
  { tag: tags.self, color: '#F7768E' },
  { tag: tags.standard(tags.typeName), color: '#7AA2F7' },
  { tag: tags.typeName, color: '#2AC3DE' },
  { tag: tags.className, color: '#2AC3DE' },
  { tag: tags.namespace, color: '#2AC3DE' },
  { tag: tags.function(tags.variableName), color: '#7DCFFF' },
  { tag: tags.function(tags.propertyName), color: '#7DCFFF' },
  { tag: tags.function(tags.definition(tags.variableName)), color: '#E0AF68' },
  { tag: tags.special(tags.name), color: '#73DACA' },
  { tag: tags.variableName, color: '#C0CAF5' },
  { tag: tags.propertyName, color: '#73DACA' },
  { tag: tags.labelName, color: '#C0CAF5' },
  { tag: tags.string, color: '#9ECE6A' },
  { tag: tags.special(tags.string), color: '#9ECE6A' },
  { tag: tags.character, color: '#9ECE6A' },
  { tag: tags.escape, color: '#89DDFF' },
  { tag: tags.number, color: '#FF9E64' },
  { tag: tags.operator, color: '#89DDFF' },
  { tag: tags.derefOperator, color: '#89DDFF' },
  { tag: tags.separator, color: '#A9B1D6' },
  { tag: tags.bracket, color: '#A9B1D6' },
  { tag: tags.brace, color: '#E0AF68' },
  { tag: tags.paren, color: '#BB9AF7' },
  { tag: tags.squareBracket, color: '#7AA2F7' },
  { tag: tags.angleBracket, color: '#89DDFF' },
]);

const vsCodeLightHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#008000', fontStyle: 'italic' },
  { tag: tags.lineComment, color: '#008000', fontStyle: 'italic' },
  { tag: tags.blockComment, color: '#008000', fontStyle: 'italic' },
  { tag: tags.processingInstruction, color: '#AF00DB' },
  { tag: tags.meta, color: '#1F2328' },
  { tag: tags.controlKeyword, color: '#AF00DB' },
  { tag: tags.definitionKeyword, color: '#0000FF' },
  { tag: tags.keyword, color: '#0000FF' },
  { tag: tags.modifier, color: '#0000FF' },
  { tag: tags.operatorKeyword, color: '#0000FF' },
  { tag: tags.null, color: '#0000FF' },
  { tag: tags.bool, color: '#0000FF' },
  { tag: tags.self, color: '#0000FF' },
  { tag: tags.standard(tags.typeName), color: '#0000FF' },
  { tag: tags.typeName, color: '#267F99' },
  { tag: tags.className, color: '#267F99' },
  { tag: tags.namespace, color: '#267F99' },
  { tag: tags.function(tags.variableName), color: '#795E26' },
  { tag: tags.function(tags.propertyName), color: '#795E26' },
  { tag: tags.function(tags.definition(tags.variableName)), color: '#795E26' },
  { tag: tags.special(tags.name), color: '#0070C1' },
  { tag: tags.variableName, color: '#001080' },
  { tag: tags.propertyName, color: '#001080' },
  { tag: tags.labelName, color: '#1F2328' },
  { tag: tags.string, color: '#A31515' },
  { tag: tags.special(tags.string), color: '#A31515' },
  { tag: tags.character, color: '#A31515' },
  { tag: tags.escape, color: '#EE0000' },
  { tag: tags.number, color: '#098658' },
  { tag: tags.operator, color: '#383A42' },
  { tag: tags.derefOperator, color: '#383A42' },
  { tag: tags.separator, color: '#383A42' },
  { tag: tags.bracket, color: '#383A42' },
  { tag: tags.brace, color: '#0431FA' },
  { tag: tags.paren, color: '#0431FA' },
  { tag: tags.squareBracket, color: '#319331' },
  { tag: tags.angleBracket, color: '#6E7781' },
]);

function buildEditorTheme(mode: 'dark' | 'light') {
  const isDark = mode === 'dark';
  return EditorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: isDark ? '#161925' : '#FFFFFF',
        color: isDark ? '#C0CAF5' : '#1E293B',
        fontFamily: 'var(--font-mono)',
        fontSize: '13.5px',
      },
      '&.cm-focused': {
        outline: 'none',
      },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: 'var(--font-mono)',
        lineHeight: '1.6',
      },
      '.cm-content': {
        padding: '10px 0',
        caretColor: isDark ? '#7AA2F7' : '#0284C7',
      },
      '.cm-line': {
        padding: '0 14px 0 8px',
      },
      '.cm-gutters': {
        backgroundColor: isDark ? '#161925' : '#F8FAFC',
        color: isDark ? '#565F89' : '#64748B',
        borderRight: isDark ? '1px solid #24293D' : '1px solid #E2E8F0',
        userSelect: 'none',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 8px 0 12px',
        minWidth: '42px',
      },
      '.cm-foldGutter .cm-gutterElement': {
        padding: '0 6px 0 2px',
        cursor: 'pointer',
        color: isDark ? '#565F89' : '#64748B',
      },
      '.cm-activeLine': {
        backgroundColor: isDark ? 'rgba(122, 162, 247, 0.07)' : 'rgba(2, 132, 199, 0.05)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: isDark ? 'rgba(122, 162, 247, 0.1)' : 'rgba(2, 132, 199, 0.08)',
        color: isDark ? '#A9B1D6' : '#0F172A',
        fontWeight: '600',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: isDark ? '#283457' : '#BAE6FD',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: isDark ? '#7AA2F7' : '#0284C7',
        borderLeftWidth: '2px',
      },
      '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': {
        backgroundColor: isDark ? 'rgba(16, 185, 129, 0.25)' : 'rgba(14, 165, 233, 0.16)',
        outline: isDark ? '1px solid #10B981' : '1px solid #0284C7',
      },
      '.cm-tooltip': {
        backgroundColor: isDark ? '#1F2437' : '#FFFFFF',
        color: isDark ? '#C0CAF5' : '#1E293B',
        border: isDark ? '1px solid #303752' : '1px solid #CBD5E1',
        borderRadius: '8px',
        boxShadow: isDark
          ? '0 8px 24px rgba(0, 0, 0, 0.5)'
          : '0 8px 24px rgba(15, 23, 42, 0.12)',
      },
      '.cm-tooltip-autocomplete > ul': {
        fontFamily: 'var(--font-mono)',
        fontSize: '12.5px',
      },
      '.cm-tooltip-autocomplete ul li': {
        padding: '4px 10px',
      },
      '.cm-tooltip-autocomplete ul li[aria-selected]': {
        backgroundColor: isDark ? '#2E3C64' : '#0284C7',
        color: '#FFFFFF',
      },
      '.cm-completionDetail': {
        marginLeft: '10px',
        fontSize: '11.5px',
        opacity: '0.75',
      },
    },
    { dark: isDark }
  );
}

const ANGLE_TEMPLATE_PREFIX_RE =
  /(?:#include\s*$|(?:^|[^\w$])(?:template\s*|std::[A-Za-z_]\w*|(?:unordered_)?(?:map|set)|(?:priority_)?queue|vector|pair|tuple|array|deque|list|stack|bitset|unique_ptr|shared_ptr|weak_ptr|function|optional|variant|span|initializer_list|complex)\s*$)/;

const smartAngleBracketHandler = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to) return false;
  const doc = view.state.doc;

  if (text === '<') {
    const line = doc.lineAt(from);
    const beforeOnLine = line.text.slice(0, from - line.from);
    if (beforeOnLine.endsWith('<')) return false;
    if (ANGLE_TEMPLATE_PREFIX_RE.test(beforeOnLine)) {
      view.dispatch({
        changes: { from, to, insert: '<>' },
        selection: { anchor: from + 1 },
      });
      return true;
    }
    return false;
  }

  if (text === '>') {
    const nextChar = doc.sliceString(from, from + 1);
    if (nextChar === '>') {
      const line = doc.lineAt(from);
      const beforeOnLine = line.text.slice(0, from - line.from);
      const openCount = (beforeOnLine.match(/</g) || []).length;
      const closeCount = (beforeOnLine.match(/>/g) || []).length;
      if (openCount > closeCount) {
        view.dispatch({ selection: { anchor: from + 1 } });
        return true;
      }
    }
  }

  return false;
});

const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(
  function CodeEditor(
    { value, onChange, onRun, filename, theme, language, zenMode },
    ref
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const themeCompartmentRef = useRef(new Compartment());
    const completionCompartmentRef = useRef(new Compartment());

    const onChangeRef = useRef(onChange);
    const onRunRef = useRef(onRun);
    onChangeRef.current = onChange;
    onRunRef.current = onRun;

    const [cursorInfo, setCursorInfo] = useState({ line: 1, col: 1 });

    useImperativeHandle(ref, () => ({
      insertSnippet(snippet: string) {
        const view = viewRef.current;
        if (!view) return;
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: snippet },
          selection: { anchor: from + snippet.length },
        });
        view.focus();
      },
    }));

    useEffect(() => {
      if (!hostRef.current) return;

      const themeCompartment = themeCompartmentRef.current;
      const completionCompartment = completionCompartmentRef.current;

      const getThemeExtensions = (mode: 'dark' | 'light') => [
        buildEditorTheme(mode),
        syntaxHighlighting(
          mode === 'dark' ? vsCodeDarkHighlight : vsCodeLightHighlight
        ),
      ];

      const state = EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter({ openText: '▾', closedText: '▸' }),
          codeFolding(),
          drawSelection(),
          indentUnit.of('    '),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          cpp(),
          smartAngleBracketHandler,
          completionCompartment.of(
            autocompletion({
              override: [createCppCompletions(language)],
              activateOnTyping: true,
              maxRenderedOptions: 12,
            })
          ),
          themeCompartment.of(getThemeExtensions(theme)),
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  onRunRef.current();
                  return true;
                },
              },
              {
                key: 'Enter',
                run: (view) => {
                  const { from, to } = view.state.selection.main;
                  if (from !== to || from === 0) return false;
                  const doc = view.state.doc;
                  const before = doc.sliceString(from - 1, from);
                  const after = doc.sliceString(from, from + 1);
                  if (before === '{' && after === '}') {
                    const line = doc.lineAt(from);
                    const baseIndent = line.text.match(/^[ \t]*/)?.[0] ?? '';
                    const innerIndent = `${baseIndent}    `;
                    const insert = `\n${innerIndent}\n${baseIndent}`;
                    view.dispatch({
                      changes: { from, to, insert },
                      selection: { anchor: from + 1 + innerIndent.length },
                    });
                    return true;
                  }
                  return false;
                },
              },
              {
                key: 'Backspace',
                run: (view) => {
                  const { from, to } = view.state.selection.main;
                  if (from !== to || from === 0) return false;
                  const pair = view.state.doc.sliceString(from - 1, from + 1);
                  if (pair === '<>') {
                    view.dispatch({
                      changes: { from: from - 1, to: from + 1, insert: '' },
                      selection: { anchor: from - 1 },
                    });
                    return true;
                  }
                  return false;
                },
              },
            ])
          ),
          keymap.of([
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...foldKeymap,
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current(update.state.doc.toString());
            }
            if (update.selectionSet || update.docChanged) {
              const head = update.state.selection.main.head;
              const line = update.state.doc.lineAt(head);
              setCursorInfo({
                line: line.number,
                col: head - line.from + 1,
              });
            }
          }),
        ],
      });

      const view = new EditorView({
        state,
        parent: hostRef.current,
      });
      viewRef.current = view;

      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // Initialize CodeMirror instance once on mount
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: themeCompartmentRef.current.reconfigure([
          buildEditorTheme(theme),
          syntaxHighlighting(
            theme === 'dark' ? vsCodeDarkHighlight : vsCodeLightHighlight
          ),
        ]),
      });
    }, [theme]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: completionCompartmentRef.current.reconfigure(
          autocompletion({
            override: [createCppCompletions(language)],
            activateOnTyping: true,
            maxRenderedOptions: 12,
          })
        ),
      });
    }, [language]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const currentDoc = view.state.doc.toString();
      if (value !== currentDoc) {
        view.dispatch({
          changes: { from: 0, to: currentDoc.length, insert: value },
        });
      }
    }, [value]);

    return (
      <div className={`editor-pane bento-card ${zenMode ? 'zen-editor-pane' : ''}`}>
        <div className="pane-header editor-tab-bar">
          <div className="file-tab active" title={filename}>
            <span className="file-tab-dot" aria-hidden="true" />
            <span className="file-tab-name">{filename}</span>
          </div>
          <span className="cursor-status">
            Ln {cursorInfo.line}, Col {cursorInfo.col}
          </span>
        </div>

        <div className="snippet-bar" role="toolbar" aria-label="1-Click Code Snippets">
          <span className="snippet-label">Snippets</span>
          <div className="snippet-pills">
            {SNIPPETS.map((s) => (
              <button
                key={s.label}
                type="button"
                className="snippet-pill"
                onClick={() => {
                  const view = viewRef.current;
                  if (!view) return;
                  const code = language === 'c' ? s.c : s.cpp;
                  const { from, to } = view.state.selection.main;
                  const cursorOffset = code.endsWith('\n}')
                    ? code.length - 2
                    : code.length;
                  view.dispatch({
                    changes: { from, to, insert: code },
                    selection: { anchor: from + cursorOffset },
                  });
                  view.focus();
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div
          ref={hostRef}
          className="codemirror-host"
          aria-label={`${filename} source code editor`}
        />
      </div>
    );
  }
);

export default CodeEditor;
