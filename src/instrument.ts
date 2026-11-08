import ts from 'typescript';

/**
 * Turns a kata file into a program that reports values instead of printing them.
 *
 * Running the output with plain `node` (type stripping) writes one JSON line per hit to stdout:
 *   {"line":12,"value":"[2, 4, 6]"}
 *   {"line":30,"error":"TypeError: x is not a function"}   (then exit 1)
 *
 * The edits are spliced into the original text at AST positions, never across a newline,
 * so every line of the output is the same line of the input. That is what keeps stack-trace
 * lines equal to original lines without source maps, and what keeps node's type stripping
 * (which also preserves positions) honest.
 *
 * What reports:
 * - every top-level expression statement (assignments, `++`/`--` and `delete` skipped;
 *   a call or await that yields `undefined` stays quiet), on the line where the statement ends
 * - every `console.log(...)` at any depth, on the line where the call starts
 * - every expression, variable or return statement whose line ends with `//?`, at any depth
 *
 * Strings from `console.log` and `//?` render unquoted, as a terminal shows them (`✅ 2`);
 * strings from plain top-level expressions keep their quotes (`"kata"`).
 */
export function instrument(source: string, fileName = 'kata.ts'): string {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: Edit[] = [];
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const endLine = (node: ts.Node) => lineOf(node.getEnd());

  /** flags: QUIET hides `undefined`, RAW prints strings without quotes (as console.log does). */
  const wrap = (expr: ts.Expression, line: number, depth: number, flags: number) => {
    edits.push({ pos: expr.getStart(sf), rank: OPEN + depth, text: `__lv.v(${line},(` });
    edits.push({ pos: expr.getEnd(), rank: CLOSE - depth, text: flags ? `),${flags})` : `))` });
  };

  const visit = (node: ts.Node, depth: number) => {
    if (isConsoleLog(node)) {
      const callee = node.expression;
      const pos = callee.getStart(sf);
      edits.push({ pos, end: callee.getEnd(), rank: OPEN + depth, text: `__lv.log(${lineOf(pos)})` });
    }

    const marked = isStatementKind(node) && hasProbeMarker(source, node);
    const topLevel = node.parent === sf && ts.isExpressionStatement(node);

    if (ts.isExpressionStatement(node) && (marked || topLevel) && !isConsoleLog(node.expression)) {
      if (marked) {
        wrap(node.expression, endLine(node), depth + 1, RAW);
      } else if (!isNoise(node.expression) && !isDirective(node)) {
        wrap(node.expression, endLine(node), depth + 1, isQuietKind(node.expression) ? QUIET : 0);
      }
    } else if (marked && ts.isReturnStatement(node) && node.expression) {
      wrap(node.expression, endLine(node), depth + 1, RAW);
    } else if (marked && ts.isVariableStatement(node)) {
      const decls = node.declarationList.declarations;
      const last = decls[decls.length - 1];
      if (ts.isIdentifier(last.name)) {
        edits.push({ pos: node.getEnd(), rank: CLOSE - depth, text: `;__lv.v(${endLine(node)},${last.name.text},${RAW});` });
      } else if (last.initializer) {
        wrap(last.initializer, endLine(node), depth + 1, RAW);
      }
    }

    ts.forEachChild(node, (child) => visit(child, depth + 1));
  };

  ts.forEachChild(sf, (child) => visit(child, 1));

  return insertPrelude(source, applyEdits(source, edits));
}

// ── edits ────────────────────────────────────────────────────────────────

interface Edit {
  pos: number;
  /** When set, the range [pos, end) is deleted. */
  end?: number;
  /** Ordering at the same position: closes (deepest first) before opens (shallowest first). */
  rank: number;
  text: string;
}

const CLOSE = 0;
const OPEN = 100_000;

const QUIET = 1;
const RAW = 2;

function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.pos - b.pos || a.rank - b.rank);
  let out = '';
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.pos > cursor) {
      out += source.slice(cursor, edit.pos);
      cursor = edit.pos;
    }
    out += edit.text;
    if (edit.end !== undefined) cursor = Math.max(cursor, edit.end);
  }
  return out + source.slice(cursor);
}

// ── node predicates ──────────────────────────────────────────────────────

function isConsoleLog(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'console' &&
    callee.name.text === 'log'
  );
}

function isStatementKind(node: ts.Node): node is ts.ExpressionStatement | ts.VariableStatement | ts.ReturnStatement {
  return ts.isExpressionStatement(node) || ts.isVariableStatement(node) || ts.isReturnStatement(node);
}

/** True when the statement's last line carries a trailing `//?` comment. */
function hasProbeMarker(source: string, node: ts.Node): boolean {
  const comments = ts.getTrailingCommentRanges(source, node.getEnd()) ?? [];
  return comments.some((c) => /^\/\/\s*\?/.test(source.slice(c.pos, c.end)));
}

/** Assignments and friends: their value is the noise the line already shows. */
function isNoise(expr: ts.Expression): boolean {
  const e = skipParens(expr);
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    return op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
  }
  if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) {
    return e.operator === ts.SyntaxKind.PlusPlusToken || e.operator === ts.SyntaxKind.MinusMinusToken;
  }
  return ts.isDeleteExpression(e) || ts.isVoidExpression(e);
}

/** Calls and awaits are often run for their effect; report them only when they return something. */
function isQuietKind(expr: ts.Expression): boolean {
  const e = skipParens(expr);
  return ts.isCallExpression(e) || ts.isAwaitExpression(e);
}

function isDirective(node: ts.ExpressionStatement): boolean {
  return ts.isStringLiteral(node.expression) && node.expression.text.startsWith('use ');
}

function skipParens(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

// ── runtime ──────────────────────────────────────────────────────────────

/**
 * The inline runtime. One line, no imports (builtins come from process.getBuiltinModule),
 * no `//` comments, so it can sit in front of line 1 without moving any line.
 * `import.meta` also makes node's module detection pick ESM, so top-level await works.
 */
const RUNTIME = `const __lv=(()=>{
const {inspect}=process.getBuiltinModule('node:util');
const {writeSync}=process.getBuiltinModule('node:fs');
const selves=[import.meta.url+':',process.getBuiltinModule('node:url').fileURLToPath(import.meta.url)+':'];
const PRELUDE=@@@@@;
Error.stackTraceLimit=50;
const cut=(s)=>s.length>200?s.slice(0,199)+'…':s;
const tidy=(s)=>{let o='',q='';for(let i=0;i<s.length;i++){const c=s[i];if(q){o+=c;if(c==='\\\\'){o+=s[++i]??'';}else if(c===q)q='';continue;}if(c==="'"||c==='"'||c==='\`'){q=c;o+=c;continue;}if(c==='['&&s[i+1]===' '){o+=c;i++;continue;}if(c===' '&&s[i+1]===']')continue;o+=c;}return o;};
const fmt=(v)=>{let s;try{s=typeof v==='string'?JSON.stringify(v):tidy(inspect(v,{depth:3,breakLength:Infinity,compact:true}));}catch{s='[uninspectable]';}return cut(s);};
const raw=(v)=>typeof v==='string'?v:fmt(v);
const emit=(o)=>{writeSync(1,JSON.stringify(o)+'\\n');};
const lineOf=(stack)=>{if(typeof stack!=='string')return 0;for(const l of stack.split('\\n')){const self=selves.find((s)=>l.includes(s));if(!self)continue;const m=/^(\\d+):(\\d+)/.exec(l.slice(l.indexOf(self)+self.length));if(!m)continue;const ln=+m[1];if(ln===1&&+m[2]<=PRELUDE)continue;return ln;}return 0;};
const log=(line)=>(...a)=>{emit({line,value:cut(a.map(raw).join(' '))});};
const stray=(...a)=>log(lineOf(new Error().stack))(...a);
for(const k of ['log','info','debug','dir','table'])console[k]=stray;
const fail=(e)=>{emit({line:lineOf(e&&e.stack),error:e instanceof Error?e.name+': '+e.message:'Uncaught '+fmt(e)});process.exit(1);};
process.on('uncaughtException',fail);
process.on('unhandledRejection',fail);
return {v:(line,value,f)=>{if(!(f&1&&value===undefined))emit({line,value:f&2?raw(value):fmt(value)});return value;},log};
})();`.replace(/\n/g, '');

const PRELUDE = (() => {
  const placeholder = '@@@@@';
  const len = RUNTIME.length;
  return RUNTIME.replace(placeholder, String(len).padStart(placeholder.length, ' '));
})();

/** The runtime goes in front of line 1, on the same line. A shebang becomes a comment of equal length. */
function insertPrelude(original: string, instrumented: string): string {
  const body = original.startsWith('#!') ? '//' + instrumented.slice(2) : instrumented;
  return PRELUDE + body;
}
