/**
 * The formulas of a paper's LaTeX source, with the author's own commands expanded, as far as the papers
 * in bench/papers.json need it. It is not TeX: groups don't limit a definition, and only simple conditions work.
 */
import fs from "node:fs";
import path from "node:path";

const TOKEN = /\\[A-Za-z@]+\*?|\\[\s\S]|\s+|[\s\S]/gu;
/** Commands that have a starred form of their own. Everywhere else a star is a symbol: \alpha* */
const STARRED = /^\\(?:(?:re|provide)?newcommand|DeclareMathOperator|DeclarePairedDelimiter|operatorname|DeclareRobustCommand|tag|[hv]space|renewcommand|providecommand)\*$/u;

function tokenize(text) {
  const out = [];
  for (const [t] of text.matchAll(TOKEN)) {
    if (/^\\[A-Za-z@]+\*$/u.test(t) && !STARRED.test(t)) out.push(t.slice(0, -1), "*");
    else if (/^\s+$/u.test(t)) out.push(/\n[^\S\n]*\n/u.test(t) ? "\n\n" : " ");
    else out.push(t);
  }
  return out;
}

/** Tokens back to text. Only a command before a letter needs a space. */
function untokenize(tokens) {
  let out = "";
  tokens.forEach((t, i) => (out += t + (/^\\[A-Za-z@]+$/u.test(t) && /^[A-Za-z@]/u.test(tokens[i + 1] ?? "") ? " " : "")));
  return out;
}

/** Commands of packages that the scorer's KaTeX doesn't know, in words it does. */
const PACKAGES = String.raw`
\newcommand{\mathbbm}[1]{\mathbb{#1}}\newcommand{\mathds}[1]{\mathbb{#1}}
\newcommand{\nicefrac}[2]{{}^{#1}/_{#2}}\newcommand{\sfrac}[2]{{}^{#1}/_{#2}}
\newcommand{\mathlarger}[1]{#1}\newcommand{\mathsmaller}[1]{#1}
\newcommand{\textsc}[1]{\text{#1}}\newcommand{\xspace}{}\newcommand{\protect}{}\newcommand{\mbox}[1]{\text{#1}}
\newcommand{\Vec}[1]{\vec{#1}}\newcommand{\Hat}[1]{\hat{#1}}\newcommand{\Bar}[1]{\bar{#1}}\newcommand{\Tilde}[1]{\tilde{#1}}
\newcommand{\abs}[1]{\left|#1\right|}\newcommand{\norm}[1]{\left\|#1\right\|}\newcommand{\Tr}{\operatorname{Tr}}\newcommand{\mhyphen}{-}
\newcommand{\vspace}[1]{}\newcommand{\linebreak}{}\newcommand{\setlength}[2]{}\newcommand{\addtocounter}[2]{}\newcommand{\setcounter}[2]{}
`;

/** Commands that take arguments, and those among them that may stand in another's argument without braces. */
const ARGUMENTS = Object.fromEntries([
  ...["frac", "dfrac", "tfrac", "cfrac", "binom", "overset", "underset", "stackrel"].map((name) => [`\\${name}`, 2]),
  ...["sqrt", "hat", "widehat", "tilde", "widetilde", "bar", "overline", "underline", "vec", "dot", "ddot", "check", "breve", "mathring"].map((name) => [`\\${name}`, 1]),
]);
const TAKES_ONE = /^\\(?:underline|overline|hat|widehat|tilde|widetilde|bar|vec|dot|mathbf|boldsymbol|bm|mathcal|mathbb|mathrm|mathfrak|mathscr|mathsf|text|operatorname)$/u;

export function expand(text, { packages = "" } = {}) {
  const macros = new Map();
  const environments = new Map();
  const flags = new Map([["iftrue", true], ["iffalse", false]]);
  // The next token is the last one
  const input = tokenize(PACKAGES + packages + withoutComments(text)).reverse();
  const out = [];
  let physics = false;

  const skipSpace = () => { while (/^\s/u.test(input.at(-1) ?? "")) input.pop(); };
  const group = (close = "}") => {
    const body = [];
    for (let depth = 0; input.length; ) {
      const t = input.pop();
      if (depth === 0 && t === close) break;
      if (t === "{") depth++;
      if (t === "}") depth--;
      body.push(t);
    }
    return body;
  };
  const argument = () => {
    skipSpace();
    const t = input.pop();
    return t === "{" ? group() : t === undefined ? [] : [t];
  };
  const option = () => {
    let spaces = 0;
    while (/^\s/u.test(input.at(-1 - spaces) ?? "")) spaces++;
    if (input.at(-1 - spaces) !== "[") return undefined;
    skipSpace();
    input.pop();
    return group("]");
  };
  const push = (tokens) => { for (let i = tokens.length - 1; i >= 0; i--) input.push(tokens[i]); };
  const nameOf = (tokens) => tokens.find((t) => t.startsWith("\\")) ?? "";
  const define = (name, macro, onlyNew = false) => { if (name && !(onlyNew && macros.has(name))) macros.set(name, macro); };
  const fill = (body, args) => {
    const done = [];
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "#" && /^[1-9]$/u.test(body[i + 1] ?? "")) done.push(...(args[Number(body[++i]) - 1] ?? []));
      else done.push(body[i]);
    }
    return done;
  };
  /** What a command that only renames another one stands for. */
  const simple = (name) => {
    for (let own; (own = macros.get(name)); ) {
      if (own.same) return own.same;
      if (own.count || own.body.length !== 1) return name;
      name = own.body[0];
    }
    return name;
  };
  /** Skip to the \else or \fi of a condition. */
  const skipBranch = (untilElse) => {
    for (let depth = 0; input.length; ) {
      const t = input.pop();
      if (/^\\if(?!f$)/u.test(t) && t !== "\\ifthenelse") depth++;
      else if (t === "\\fi" && depth-- === 0) return;
      else if (t === "\\else" && depth === 0 && untilElse) return;
    }
  };

  for (let steps = 0; input.length; ) {
    if (++steps > 2e7) throw new Error("a command that never ends");
    const t = input.pop();
    if (!t.startsWith("\\") || t.length < 2) {
      out.push(t);
      continue;
    }
    const macro = macros.get(t);
    if (macro) {
      if (macro.same) {
        out.push(macro.same);
        continue;
      }
      let star = false;
      if (macro.star && input.at(-1) === "*") star = Boolean(input.pop());
      const args = [];
      if (macro.first !== undefined) args.push(option() ?? macro.first);
      while (args.length < macro.count) args.push(argument());
      push(fill(star ? macro.star : macro.body, args));
      continue;
    }
    switch (t) {
      case "\\newcommand": case "\\newcommand*": case "\\renewcommand": case "\\renewcommand*": case "\\providecommand": case "\\providecommand*":
      case "\\DeclareRobustCommand": case "\\DeclareRobustCommand*": {
        const name = nameOf(argument());
        const count = Number(option()?.join("") ?? 0);
        const first = option();
        define(name, { count, first, body: argument() }, t.startsWith("\\provide"));
        break;
      }
      case "\\def": case "\\gdef": case "\\edef": case "\\xdef": {
        skipSpace();
        const name = input.pop();
        let count = 0;
        while (input.length && input.at(-1) !== "{") if (input.pop() === "#") count++;
        define(name, { count, body: argument() });
        break;
      }
      case "\\let": {
        skipSpace();
        const name = input.pop();
        skipSpace();
        if (input.at(-1) === "=") input.pop();
        skipSpace();
        const old = input.pop();
        define(name, macros.get(old) ?? { same: old });
        break;
      }
      case "\\DeclareMathOperator": case "\\DeclareMathOperator*": {
        const name = nameOf(argument());
        define(name, { count: 0, body: [t.endsWith("*") ? "\\operatorname*" : "\\operatorname", "{", ...argument(), "}"] });
        break;
      }
      case "\\DeclarePairedDelimiter": {
        const [name, left, right] = [nameOf(argument()), argument(), argument()];
        define(name, { count: 2, first: [], body: [...left, "#", "2", ...right], star: ["\\left", ...left, "#", "2", "\\right", ...right] });
        break;
      }
      case "\\newenvironment": case "\\renewenvironment": {
        if (input.at(-1) === "*") input.pop();
        const name = argument().join("");
        const count = Number(option()?.join("") ?? 0);
        const first = option();
        environments.set(name, { count, first, begin: argument(), end: argument() });
        break;
      }
      case "\\newif": {
        const name = input.pop();
        const key = name.slice(1);
        flags.set(key, false);
        for (const value of [true, false]) define(`\\${key.slice(2)}${value}`, { count: 0, body: ["\\@flag", ...(value ? "1" : "0"), "{", ...key, "}"] });
        break;
      }
      case "\\@flag": {
        const value = input.pop() === "1";
        flags.set(argument().join(""), value);
        break;
      }
      case "\\if": case "\\ifx": case "\\ifnum": case "\\ifdim": case "\\ifcase":
        // Only the usual way to hide a part, \if0 … \fi, occurs in the text of a paper
        skipBranch(true);
        break;
      case "\\else":
        skipBranch(false);
        break;
      case "\\fi":
        break;
      case "\\begin": {
        const name = argument().join("");
        if (/^(?:comment|tikzpicture|tikzcd|verbatim\*?|lstlisting|CCSXML|filecontents\*?)$/u.test(name)) {
          for (let last = ""; input.length; ) {
            last = (last + input.pop()).slice(-40);
            if (last.endsWith(`\\end{${name}}`)) break;
          }
          break;
        }
        const own = environments.get(name);
        if (own) {
          const args = [];
          if (own.first !== undefined) args.push(option() ?? own.first);
          while (args.length < own.count) args.push(argument());
          push(fill(own.begin, args));
        } else out.push("\\begin", "{", name, "}");
        break;
      }
      case "\\end": {
        const name = argument().join("");
        const own = environments.get(name);
        if (own) push(own.end);
        else out.push("\\end", "{", name, "}");
        break;
      }
      case "\\verb": {
        const mark = input.pop();
        while (input.length && input.pop() !== mark);
        break;
      }
      case "\\usepackage":
        option();
        if (argument().join("").split(/\s*,\s*/u).includes("physics")) physics = true;
        break;
      case "\\braket": {
        if (!physics) {
          out.push(t);
          break;
        }
        const bra = argument();
        push(["\\langle", ...bra, "|", ...(input.at(-1) === "{" ? argument() : bra), "\\rangle"]);
        break;
      }
      case "\\exp": case "\\log": case "\\ln": case "\\sin": case "\\cos": case "\\tan":
        out.push(t);
        // With physics the braces of the argument are printed
        if (physics && input.at(-1) === "{") push(["\\{", ...argument(), "\\}"]);
        break;
      case "\\dyad": case "\\ketbra": {
        // The second argument may be left out
        const ket = argument();
        const bra = input.at(-1) === "{" ? argument() : ket;
        push(["|", ...ket, "\\rangle", "\\langle", ...bra, "|"]);
        break;
      }
      case "\\indices": {
        // Indices one after the other, T_a{}^b
        let depth = 0;
        let first = true;
        for (const part of argument()) {
          if (part === "{") depth++;
          if (part === "}") depth--;
          if (!depth && /^[_^]$/u.test(part) && !first) out.push("{", "}");
          if (!depth && /^[_^]$/u.test(part)) first = false;
          out.push(part);
        }
        break;
      }
      case "\\@setsize": case "\\@setfontsize":
        // The first argument is the name of the size, often the very command that is being defined
        for (let i = t === "\\@setsize" ? 4 : 3; i > 0; i--) argument();
        break;
      case "\\tikz": case "\\hypersetup": case "\\pgfplotsset": case "\\tikzset": case "\\label":
        option();
        argument();
        break;
      default:
        if (flags.has(t.slice(1))) {
          if (!flags.get(t.slice(1))) skipBranch(true);
          break;
        }
        out.push(t);
        // An argument without braces is one command, with all that it stands for: \hat\x, \frac\a\b
        if (ARGUMENTS[t]) {
          const root = t === "\\sqrt" ? option() : undefined;
          const args = Array.from({ length: ARGUMENTS[t] }, () => {
            const arg = argument();
            return arg.length === 1 && TAKES_ONE.test(simple(arg[0])) ? [arg[0], "{", ...argument(), "}"] : arg;
          });
          push([...(root ? ["[", ...root, "]"] : []), ...args.flatMap((arg) => ["{", ...arg, "}"])]);
        }
    }
  }
  return untokenize(out);
}

function withoutComments(text) {
  return text.replace(/\r\n?/gu, "\n").replace(/(?<!\\)((?:\\\\)*)%[^\n]*(?:\n[^\S\n]*|$)/gu, "$1");
}

const DISPLAYS = /^(?:equation|align|flalign|alignat|xalignat|gather|multline|eqnarray|displaymath|dmath)\*?$/u;
/** Commands whose argument is prose again. */
const PROSE = /^\\(?:text\w*|mbox|hbox|intertext|shortintertext|footnote|fbox|parbox)$/u;

/** All formulas of an expanded source, in order. */
export function formulasOf(text) {
  const tokens = tokenize(text);
  const out = [];
  /** The end of the math that begins at i, where `closes` tells whether a token ends it. */
  const endOf = (i, closes) => {
    let depth = 0;
    const prose = [];
    for (; i < tokens.length; i++) {
      const t = tokens[i];
      if (!prose.length && closes(i, depth)) return i;
      if (t === "{") {
        let k = i - 1;
        while (tokens[k] === " ") k--;
        if (PROSE.test(tokens[k] ?? "")) prose.push(depth);
        depth++;
      } else if (t === "}") {
        depth--;
        if (prose.at(-1) === depth) prose.pop();
      }
    }
    return -1;
  };
  const nameAt = (i) => {
    let name = "";
    for (let k = i + 2; k < tokens.length && tokens[k] !== "}"; k++) name += tokens[k];
    return name;
  };
  const add = (display, body, name = "") => {
    const tex = untokenize(body).replace(/\\ensuremath(?![A-Za-z])/gu, "");
    const env = /^(?:align|flalign|alignat|xalignat|eqnarray)/u.test(name) ? "aligned" : /^(?:gather|multline)/u.test(name) ? "gathered" : "";
    // Words between the lines of a display stand on lines of their own
    const parts = display ? betweenWords(tex) : [{ tex }];
    for (const part of parts) {
      if (part.words !== undefined) out.push(...formulasOf(part.words));
      // A number of a formula or a section, set between dollars
      else if (/^[()[\]\s.,]*\\(?:eq)?ref\s*\{[^}]*\}[()[\]\s.,]*$/u.test(part.tex)) continue;
      else if (part.tex.trim()) out.push({ display, tex: env ? `\\begin{${env}} ${part.tex.trim()} \\end{${env}}` : part.tex.trim() });
    }
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let end = -1;
    if (t === "$" && tokens[i + 1] === "$") {
      end = endOf(i + 2, (k) => tokens[k] === "$" && tokens[k + 1] === "$");
      if (end > 0) add(true, tokens.slice(i + 2, end));
      if (end > 0) end++;
    } else if (t === "$") {
      end = endOf(i + 1, (k) => tokens[k] === "$");
      if (end > 0) add(false, tokens.slice(i + 1, end));
    } else if (t === "\\(" || t === "\\[") {
      end = endOf(i + 1, (k) => tokens[k] === (t === "\\(" ? "\\)" : "\\]"));
      if (end > 0) add(t === "\\[", tokens.slice(i + 1, end));
    } else if (t === "\\ensuremath") {
      let k = i + 1;
      while (tokens[k] === " ") k++;
      end = tokens[k] === "{" ? endOf(k + 1, (n, depth) => depth === 0 && tokens[n] === "}") : k;
      if (end > 0) add(false, tokens[k] === "{" ? tokens.slice(k + 1, end) : [tokens[k]]);
    } else if (t === "\\begin") {
      const name = nameAt(i);
      if (!DISPLAYS.test(name) && name !== "math") continue;
      let from = i + 3 + name.length;
      if (/alignat/u.test(name)) while (tokens[from - 1] !== "}" || from === i + 3 + name.length) from++;
      end = endOf(from, (k) => tokens[k] === "\\end" && nameAt(k) === name);
      if (end > 0) add(name !== "math", tokens.slice(from, end), name);
      if (end > 0) end += 2 + name.length;
    }
    if (end > 0) i = end;
  }
  return out;
}

function betweenWords(tex) {
  const parts = [];
  let rest = tex;
  for (let m; (m = /\\(?:short)?intertext\s*\{/u.exec(rest)); ) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < rest.length && depth; i++) depth += rest[i] === "\\" ? (i++, 0) : rest[i] === "{" ? 1 : rest[i] === "}" ? -1 : 0;
    parts.push({ tex: rest.slice(0, m.index) }, { words: rest.slice(m.index + m[0].length, i - 1) });
    rest = rest.slice(i);
  }
  return [...parts, { tex: rest }];
}

/** The whole text of a paper: its main file with the files it takes in, its bibliography and its own style. */
export function readSource(main) {
  const dir = path.dirname(main);
  const decode = (file) => {
    const data = fs.readFileSync(file);
    const text = data.toString("utf8");
    return text.includes("\ufffd") ? data.toString("latin1") : text;
  };
  const at = (name, ...endings) => endings.map((e) => path.join(dir, name.trim() + e)).find((f) => f.startsWith(dir + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile());
  const read = (file, depth = 0) => {
    if (depth > 8) return "";
    return withoutComments(decode(file))
      .replace(/\\(?:input|include|subfile)\s*\{([^}]*)\}/gu, (all, name) => (at(name, ".tex", "") ? `${read(at(name, ".tex", ""), depth + 1).replace(/^[\s\S]*?\\begin\{document\}|\\end\{document\}[\s\S]*$/gu, "")} ` : " "))
      .replace(/\\bibliography\s*\{[^}]*\}/u, () => {
        const bbl = main.replace(/\.tex$/u, ".bbl");
        return fs.existsSync(bbl) ? decode(bbl) : " ";
      });
  };
  let text = read(main);
  // A style that the author wrote. Copies of public ones are known by the notice at their top
  for (const [, names] of text.matchAll(/\\usepackage(?:\[[^\]]*\])?\{([^}]*)\}/gu)) {
    for (const name of names.split(",")) {
      const file = at(name, ".sty");
      const style = file && decode(file);
      if (style && !/copyright|LPPL|Public License/iu.test(style.slice(0, 4000))) text = `${withoutComments(style)}\n${text}`;
    }
  }
  return text.replace(/\\end\{document\}[\s\S]*$/u, "");
}
