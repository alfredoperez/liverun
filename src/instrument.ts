import ts from 'typescript';
import { TREE_BYTES, TREE_DEPTH, TREE_TOTAL } from './valueTree';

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
 * - `//? <expr>`: the same, but `<expr>` is evaluated with `$` bound to the value and its
 *   result is reported instead (`users //? $.map(u => u.name)`)
 * - `/*?*\/` (optionally `/*? <expr> *\/`) right before an expression, anywhere: that
 *   expression's value, on the line where the expression starts (`getUser(/*?*\/ id)`)
 *
 * Strings from `console.log`, `//?` and `/*?*\/` render unquoted, as a terminal shows them
 * (`✅ 2`); strings from plain top-level expressions keep their quotes (`"kata"`).
 *
 * Each hit also carries `tree`, a JSON-safe structured copy of the value (see `ValueTree`).
 */
export function instrument(source: string, fileName = 'kata.ts'): string {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: Edit[] = [];
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const endLine = (node: ts.Node) => lineOf(node.getEnd());
  /** `/*?*\/` comments already given to an expression (the outermost one that follows it). */
  const claimed = new Set<number>();
  /** Top-level expression statements without a marker. */
  const plain: { expr: ts.Expression; depth: number }[] = [];

  /** flags: QUIET hides `undefined`, RAW prints strings without quotes (as console.log does). */
  const wrap = (expr: ts.Expression, line: number, depth: number, flags: number, transform?: string) => {
    edits.push({ pos: expr.getStart(sf), rank: OPEN + depth, text: `__lv.v(${line},(` });
    edits.push({ pos: expr.getEnd(), rank: CLOSE - depth, text: `)${tail(flags, transform)})` });
  };

  const visit = (node: ts.Node, depth: number) => {
    if (isConsoleLog(node)) {
      const callee = node.expression;
      const pos = callee.getStart(sf);
      edits.push({ pos, end: callee.getEnd(), rank: OPEN + depth, text: `__lv.log(${lineOf(pos)})` });
    }

    if (isValueExpression(node)) {
      const inline = inlineMarker(source, node, claimed);
      if (inline) {
        claimed.add(inline.pos);
        wrap(node, lineOf(node.getStart(sf)), depth, RAW, inline.transform);
      }
    }

    const probe = isStatementKind(node) ? probeMarker(source, node) : undefined;
    const marked = probe !== undefined;
    const topLevel = node.parent === sf && ts.isExpressionStatement(node);

    if (ts.isExpressionStatement(node) && (marked || topLevel) && !isConsoleLog(node.expression)) {
      if (marked) {
        wrap(node.expression, endLine(node), depth + 1, RAW, probe.transform);
      } else if (!isNoise(node.expression) && !isDirective(node)) {
        // Decided after the walk: a `/*?*\/` inside the statement reports instead of it.
        plain.push({ expr: node.expression, depth: depth + 1 });
      }
    } else if (probe && ts.isReturnStatement(node) && node.expression) {
      wrap(node.expression, endLine(node), depth + 1, RAW, probe.transform);
    } else if (probe && ts.isVariableStatement(node)) {
      const decls = node.declarationList.declarations;
      const last = decls[decls.length - 1];
      if (ts.isIdentifier(last.name)) {
        edits.push({
          pos: node.getEnd(),
          rank: CLOSE - depth,
          text: `;__lv.v(${endLine(node)},${last.name.text}${tail(RAW, probe.transform)});`,
        });
      } else if (last.initializer) {
        wrap(last.initializer, endLine(node), depth + 1, RAW, probe.transform);
      }
    }

    ts.forEachChild(node, (child) => visit(child, depth + 1));
  };

  ts.forEachChild(sf, (child) => visit(child, 1));

  for (const { expr, depth } of plain) {
    const hasInline = [...claimed].some((pos) => pos >= expr.pos && pos < expr.end);
    if (!hasInline) wrap(expr, endLine(expr), depth, isQuietKind(expr) ? QUIET : 0);
  }

  return insertPrelude(source, applyEdits(source, edits));
}

/** The arguments after the value in `__lv.v(line, value, ...)`. */
function tail(flags: number, transform?: string): string {
  if (transform) return `,${flags},($)=>(${transform})`;
  return flags ? `,${flags}` : '';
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

interface Probe {
  /** The expression to report instead of the value, with `$` bound to the value. */
  transform?: string;
}

/** The statement's last line carries a trailing `//?` comment, maybe with a `$` expression after it. */
function probeMarker(source: string, node: ts.Node): Probe | undefined {
  const comments = ts.getTrailingCommentRanges(source, node.getEnd()) ?? [];
  for (const c of comments) {
    const m = /^\/\/\s*\?(.*)$/.exec(source.slice(c.pos, c.end));
    if (m) return { transform: transformText(m[1]) };
  }
  return undefined;
}

/** A `/*?*\/` (or `/*? $.x *\/`) comment in front of `node`, not yet claimed by an outer expression. */
function inlineMarker(source: string, node: ts.Node, claimed: Set<number>): (Probe & { pos: number }) | undefined {
  // Mid-line, the comment is "trailing" trivia of the token before; after a newline, "leading".
  const comments = [...(ts.getTrailingCommentRanges(source, node.pos) ?? []), ...(ts.getLeadingCommentRanges(source, node.pos) ?? [])];
  for (const c of comments) {
    if (claimed.has(c.pos) || c.kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const m = /^\/\*\s*\?([\s\S]*)\*\/$/.exec(source.slice(c.pos, c.end));
    if (m) return { pos: c.pos, transform: transformText(m[1]) };
  }
  return undefined;
}

/**
 * The text after a marker, when it is a single valid expression; anything else (a note,
 * a half-typed expression) is ignored, so the marker reports the plain value and the file
 * still runs. A trailing `//` comment is dropped.
 */
export function transformText(text: string): string | undefined {
  const t = text.trim();
  if (!t || t.includes('\n')) return undefined;
  const sf = ts.createSourceFile('t.ts', `(${t}\n)`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const diagnostics = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? [];
  const stmt = sf.statements[0];
  if (diagnostics.length > 0 || sf.statements.length !== 1 || !stmt || !ts.isExpressionStatement(stmt)) return undefined;
  if (!ts.isParenthesizedExpression(stmt.expression)) return undefined;
  return stmt.expression.expression.getText(sf);
}

/** An expression in a value position: not a declaration or property name, not a type. */
function isValueExpression(node: ts.Node): node is ts.Expression {
  if (!ts.isExpression(node) || ts.isPartOfTypeNode(node)) return false;
  const parent = node.parent;
  if (!parent) return false;
  if ((parent as { name?: ts.Node }).name === node) return false;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isDecorator(parent)) return false;
  if (ts.isExpressionWithTypeArguments(parent)) return false;
  return true;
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
 * Builds the structured value (`ValueTree`, as JSON text) inside the child process.
 * Same rules as RUNTIME: no `//` comments, every statement ends in `;`, no backslashes or
 * backticks. Builtins come from globalThis so a kata's own `class Map` cannot shadow them.
 */
const TREE = `const {Map:gMap,Set:gSet,Date:gDate,RegExp:gRegExp,Error:gError,Array:gArray,ArrayBuffer:gArrayBuffer,DataView:gDataView,Object:gObject,Reflect:gReflect,Function:gFunction,Number:gNumber}=globalThis;
const TREE_DEPTH=${TREE_DEPTH},TREE_BYTES=${TREE_BYTES},TREE_TOTAL=${TREE_TOTAL};
let treeTotal=0;
const ctorName=(o)=>{const p=gObject.getPrototypeOf(o);if(p===null)return 'null prototype';const c=p.constructor;return typeof c==='function'&&c.name?c.name:'Object';};
const toTree=(root,many)=>{
let budget=TREE_BYTES;let ids=0;const path=new gMap();
const label=(v)=>gArray.isArray(v)?'Array('+v.length+')':v instanceof gMap?'Map('+v.size+')':v instanceof gSet?'Set('+v.size+')':ctorName(v);
const walk=(v,d)=>{
budget-=28;
if(v===null)return {kind:'null'};
const t=typeof v;
if(t==='undefined')return {kind:'undefined'};
if(t==='boolean')return {kind:'boolean',value:v};
if(t==='number')return {kind:'number',value:gNumber.isFinite(v)?(gObject.is(v,-0)?'-0':v):String(v)};
if(t==='bigint'){const s=String(v);budget-=s.length;return {kind:'bigint',value:s};}
if(t==='string'){const max=Math.max(0,budget);let sv=v.length>max?v.slice(0,max):v;let c=JSON.stringify(sv).length-2;while(c>max&&sv.length>0){sv=sv.slice(0,Math.floor(sv.length*max/c));c=JSON.stringify(sv).length-2;}budget-=c;return sv.length<v.length?{kind:'string',value:sv,length:v.length}:{kind:'string',value:v};}
if(t==='symbol'){const s=String(v.description??'');budget-=s.length;return {kind:'symbol',description:s};}
if(t==='function'){let cls=false;try{cls=gFunction.prototype.toString.call(v).startsWith('class');}catch{}const n={kind:'function',name:String(v.name||'')};if(cls)n.isClass=true;return n;}
const seen=path.get(v);
if(seen){if(seen.id===undefined)seen.id=++ids;return {kind:'circular',ref:seen.id};}
if(v instanceof gDate){const ms=v.getTime();return {kind:'date',value:gNumber.isNaN(ms)?'Invalid Date':v.toISOString()};}
if(v instanceof gRegExp){const s=String(v);budget-=s.length;return {kind:'regexp',value:s};}
if(v instanceof gError){const n={kind:'error',name:String(v.name),message:String(v.message)};budget-=n.name.length+n.message.length;return n;}
if(d>=TREE_DEPTH)return {kind:'cut',reason:'depth',label:label(v)};
const fill=(n,add)=>{path.set(v,n);try{add();}finally{path.delete(v);}return n;};
const list=(n,len)=>fill(n,()=>{for(let i=0;i<len&&budget>0;i++)n.items.push(safe(v[i],d+1));});
if(gArray.isArray(v))return list({kind:'array',length:v.length,items:[]},v.length);
if(gArrayBuffer.isView(v)&&!(v instanceof gDataView))return list({kind:'array',className:ctorName(v),length:v.length,items:[]},v.length);
if(v instanceof gMap){const n={kind:'map',size:v.size,entries:[]};return fill(n,()=>{for(const [k,x] of v){if(budget<=0)break;n.entries.push({key:safe(k,d+1),value:safe(x,d+1)});}});}
if(v instanceof gSet){const n={kind:'set',size:v.size,items:[]};return fill(n,()=>{for(const x of v){if(budget<=0)break;n.items.push(safe(x,d+1));}});}
const keys=gReflect.ownKeys(v).filter((k)=>gObject.prototype.propertyIsEnumerable.call(v,k));
const cn=ctorName(v);
const n={kind:'object'};
if(cn!=='Object')n.className=cn;
n.size=keys.length;n.entries=[];
return fill(n,()=>{for(const k of keys){if(budget<=0)break;const key=typeof k==='symbol'?'['+String(k)+']':k;budget-=key.length+20;const desc=gObject.getOwnPropertyDescriptor(v,k);n.entries.push({key,value:desc&&!('value' in desc)?{kind:'getter'}:safe(desc?desc.value:undefined,d+1)});}});
};
const safe=(v,d)=>{try{return walk(v,d);}catch{return {kind:'unknown'};}};
const out=many?{kind:'args',items:root.map((x)=>safe(x,0))}:safe(root,0);
let s;
try{s=JSON.stringify(out);}catch{s='{"kind":"unknown"}';}
if(s.length>TREE_BYTES*1.5)s='{"kind":"cut","reason":"size"}';
return s;
};
const treeOf=(v,many)=>{if(treeTotal>=TREE_TOTAL)return undefined;const s=toTree(v,many);treeTotal+=s.length;return s;};`;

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
${TREE}
const hit=(line,text,t)=>{writeSync(1,'{"line":'+line+',"value":'+JSON.stringify(text)+(t===undefined?'':',"tree":'+t)+'}\\n');};
const log=(line)=>(...a)=>{hit(line,cut(a.map(raw).join(' ')),treeOf(a.length===1?a[0]:a,a.length!==1));};
const stray=(...a)=>log(lineOf(new Error().stack))(...a);
for(const k of ['log','info','debug','dir','table'])console[k]=stray;
const fail=(e)=>{emit({line:lineOf(e&&e.stack),error:e instanceof Error?e.name+': '+e.message:'Uncaught '+fmt(e)});process.exit(1);};
process.on('uncaughtException',fail);
process.on('unhandledRejection',fail);
const v=(line,value,f,fn)=>{let shown=value;if(fn){try{shown=fn(value);}catch(e){hit(line,'$ failed: '+(e instanceof gError?e.name+': '+e.message:raw(e)),treeOf(e,false));return value;}}if(!(f&1&&shown===undefined))hit(line,f&2?raw(shown):fmt(shown),treeOf(shown,false));return value;};
return {v,log};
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
