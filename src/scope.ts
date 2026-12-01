/**
 * Which files LiveRun runs on. Pure, so it is tested without VS Code.
 *
 * Off by default: a file runs only when it matches a `liverun.include` glob, or was turned on
 * by hand ("LiveRun: turn on for this file"), or is a scratch buffer. "Turn off for this file"
 * beats a glob.
 */

export interface ScopeInput {
  /** Absolute path of the file. */
  path: string;
  /** Workspace folders the path may be relative to. */
  roots: string[];
  include: string[];
  /** Turned on by hand. */
  on: boolean;
  /** Turned off by hand. */
  off: boolean;
}

export function inScope(s: ScopeInput): boolean {
  if (s.off) return false;
  if (s.on) return true;
  return matchesInclude(s.path, s.include, s.roots);
}

/**
 * True when `path` matches one of `globs`, either as an absolute path or relative to one of
 * `roots`. A glob without a `/` matches the file name anywhere (`*.kata.ts`).
 */
export function matchesInclude(path: string, globs: string[], roots: string[] = []): boolean {
  const abs = toSlash(path);
  const candidates = [abs];
  for (const root of roots) {
    const r = toSlash(root).replace(/\/+$/, '') + '/';
    if (abs.startsWith(r)) candidates.push(abs.slice(r.length));
  }
  return globs.some((g) => {
    const glob = toSlash(g.trim());
    if (!glob) return false;
    const re = globToRegExp(glob.includes('/') ? glob : `**/${glob}`);
    return candidates.some((c) => re.test(c));
  });
}

/** `**` any folders, `*` within a segment, `?` one char, `{a,b}` alternatives, `[abc]` a class. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // `**/` matches zero or more folders; a trailing `**` matches the rest
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{') {
      braces++;
      re += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      re += ')';
    } else if (c === ',' && braces > 0) {
      re += '|';
    } else if (c === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close > i + 1) {
        re += '[' + glob.slice(i + 1, close).replace(/\\/g, '\\\\') + ']';
        i = close;
      } else {
        re += '\\[';
      }
    } else {
      re += c.replace(/[.+^${}()|[\]\\/]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

function toSlash(p: string): string {
  return p.replace(/\\/g, '/');
}
