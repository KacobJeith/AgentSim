import "server-only";

/**
 * A tiny, whitelisted arithmetic expression compiler (design §5.6).
 *
 * Grammar (no member access, no calls except whitelisted fns, no statements):
 *   expr    := add
 *   add     := mul (("+" | "-") mul)*
 *   mul     := unary (("*" | "/" | "%") unary)*
 *   unary   := ("-" | "+") unary | primary
 *   primary := number | ident | fn "(" args ")" | "(" expr ")"
 *
 * Identifiers resolve against a frozen, whitelisted context bag. There is NO
 * eval / Function, no property access, no Node reach. Anything outside the
 * grammar throws at compile time (so a bad FieldDef fails at deploy).
 */

const FUNCS: Record<string, (...a: number[]) => number> = {
  min: Math.min,
  max: Math.max,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  clamp: (x, lo, hi) => Math.min(hi, Math.max(lo, x)),
};

type Token =
  | { t: "num"; v: number }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "punc"; v: string };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[0-9.eE+\-]/.test(src[j])) {
        // allow exponent sign only right after e/E
        if ((src[j] === "+" || src[j] === "-") && !/[eE]/.test(src[j - 1])) break;
        j++;
      }
      const num = Number(src.slice(i, j));
      if (!Number.isFinite(num)) throw new Error(`Bad number near "${src.slice(i, j)}"`);
      tokens.push({ t: "num", v: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j++;
      tokens.push({ t: "id", v: src.slice(i, j) });
      i = j;
      continue;
    }
    if ("+-*/%".includes(c)) {
      tokens.push({ t: "op", v: c });
      i++;
      continue;
    }
    if ("(),".includes(c)) {
      tokens.push({ t: "punc", v: c });
      i++;
      continue;
    }
    throw new Error(`Illegal character "${c}" in expression`);
  }
  return tokens;
}

type Node =
  | { k: "num"; v: number }
  | { k: "id"; v: string }
  | { k: "unary"; op: string; x: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "call"; fn: string; args: Node[] };

function parse(tokens: Token[], allowedIdents: Set<string>): Node {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseExpr(): Node {
    return parseAdd();
  }
  function parseAdd(): Node {
    let node = parseMul();
    while (peek() && peek().t === "op" && (peek().v === "+" || peek().v === "-")) {
      const op = next().v as string;
      node = { k: "bin", op, a: node, b: parseMul() };
    }
    return node;
  }
  function parseMul(): Node {
    let node = parseUnary();
    while (peek() && peek().t === "op" && "*/%".includes(peek().v as string)) {
      const op = next().v as string;
      node = { k: "bin", op, a: node, b: parseUnary() };
    }
    return node;
  }
  function parseUnary(): Node {
    if (peek() && peek().t === "op" && (peek().v === "-" || peek().v === "+")) {
      const op = next().v as string;
      return { k: "unary", op, x: parseUnary() };
    }
    return parsePrimary();
  }
  function parsePrimary(): Node {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");
    if (tok.t === "num") {
      next();
      return { k: "num", v: tok.v };
    }
    if (tok.t === "id") {
      next();
      if (peek() && peek().t === "punc" && peek().v === "(") {
        // function call
        if (!(tok.v in FUNCS)) throw new Error(`Unknown function "${tok.v}"`);
        next(); // (
        const args: Node[] = [];
        if (!(peek() && peek().t === "punc" && peek().v === ")")) {
          args.push(parseExpr());
          while (peek() && peek().t === "punc" && peek().v === ",") {
            next();
            args.push(parseExpr());
          }
        }
        if (!(peek() && peek().t === "punc" && peek().v === ")"))
          throw new Error(`Expected ")" after ${tok.v}(...)`);
        next();
        return { k: "call", fn: tok.v, args };
      }
      if (!allowedIdents.has(tok.v))
        throw new Error(`Unknown identifier "${tok.v}" (not in evaluation context)`);
      return { k: "id", v: tok.v };
    }
    if (tok.t === "punc" && tok.v === "(") {
      next();
      const inner = parseExpr();
      if (!(peek() && peek().t === "punc" && peek().v === ")"))
        throw new Error('Expected ")"');
      next();
      return inner;
    }
    throw new Error(`Unexpected token "${tok.v}"`);
  }

  const node = parseExpr();
  if (pos !== tokens.length) throw new Error("Trailing tokens in expression");
  return node;
}

export type CompiledExpr = {
  source: string;
  identifiers: string[];
  eval: (ctx: Record<string, number>) => number;
};

/** Whitelisted identifiers available to a FieldDef expression. */
export const FIELD_CONTEXT_KEYS = [
  "startedAt",
  "now",
  "progress",
  "baseSpeed",
  "effectiveSpeed",
  "distanceTotal",
  "distanceRemaining",
  "seq",
] as const;

/** Compile + validate an expression at deploy time. Throws on anything illegal. */
export function compileExpression(
  source: string,
  allowedIdents: readonly string[] = FIELD_CONTEXT_KEYS,
): CompiledExpr {
  const allowed = new Set(allowedIdents);
  const ast = parse(tokenize(source), allowed);
  const used = new Set<string>();
  (function walk(n: Node) {
    if (n.k === "id") used.add(n.v);
    else if (n.k === "unary") walk(n.x);
    else if (n.k === "bin") {
      walk(n.a);
      walk(n.b);
    } else if (n.k === "call") n.args.forEach(walk);
  })(ast);

  function evalNode(n: Node, ctx: Record<string, number>): number {
    switch (n.k) {
      case "num":
        return n.v;
      case "id": {
        const v = ctx[n.v];
        if (typeof v !== "number" || !Number.isFinite(v)) return NaN;
        return v;
      }
      case "unary": {
        const x = evalNode(n.x, ctx);
        return n.op === "-" ? -x : x;
      }
      case "bin": {
        const a = evalNode(n.a, ctx);
        const b = evalNode(n.b, ctx);
        switch (n.op) {
          case "+":
            return a + b;
          case "-":
            return a - b;
          case "*":
            return a * b;
          case "/":
            return a / b;
          case "%":
            return a % b;
          default:
            throw new Error(`bad op ${n.op}`);
        }
      }
      case "call":
        return FUNCS[n.fn](...n.args.map((a) => evalNode(a, ctx)));
    }
  }

  return {
    source,
    identifiers: [...used],
    eval: (ctx) => evalNode(ast, ctx),
  };
}
