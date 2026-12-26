const PREFIXES: Record<string, string> = {
  pico: "p",
  nano: "n",
  micro: "µ",
  milli: "m",
  centi: "c",
  deci: "d",
  kilo: "k",
  mega: "M",
  giga: "G",
  tera: "T",
};

const UNITS: Record<string, string> = {
  meter: "m",
  metre: "m",
  second: "s",
  minute: "min",
  hour: "h",
  day: "d",
  hertz: "Hz",
  volt: "V",
  ampere: "A",
  ohm: "Ω",
  farad: "F",
  newton: "N",
  decibel: "dB",
  percent: "%",
  gram: "g",
  kelvin: "K",
  celsius: "°C",
  degree: "°",
  coulomb: "C",
  joule: "J",
  watt: "W",
  siemens: "S",
  tesla: "T",
  henry: "H",
  byte: "B",
  bit: "bit",
  pixel: "px",
};

// Math names follow unicode-math-table.tex, as bib.py does, so each character that bib.py writes as a macro comes back as itself.
const SYMBOLS: Record<string, string> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
  pm: "±",
  mp: "∓",
  times: "×",
  cdot: "⋅",
  ast: "∗",
  geq: "≥",
  leq: "≤",
  neq: "≠",
  approx: "≈",
  simeq: "≃",
  sim: "∼",
  equiv: "≡",
  ll: "≪",
  gg: "≫",
  propto: "∝",
  in: "∈",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftrightarrow: "⇔",
  nabla: "∇",
  partial: "∂",
  sum: "∑",
  infty: "∞",
  prime: "′",
  ldots: "…",
  dots: "…",
  pounds: "£",
  textasciitilde: "~",
  textasciicircum: "^",
  textbackslash: "\\",
  textbraceleft: "{",
  textbraceright: "}",
  textless: "<",
  textgreater: ">",
  S: "§",
  P: "¶",
};

// Letters LaTeX writes as commands; a dotless i or j stands for the plain letter under an accent, which is dropped.
const LETTERS: Record<string, string> = {
  o: "ø", O: "Ø", ss: "ß", SS: "SS", l: "ł", L: "Ł", aa: "å", AA: "Å", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", i: "i", j: "j",
};

// The math groups that bib.py writes for a character with no single macro.
const MATH_GROUPS: Record<string, string> = { "-": "−", "\\prime\\prime": "″", "\\prime\\prime\\prime": "‴" };

const RAISED: Record<string, string> = Object.fromEntries([..."0123456789+-−()ni"].map((char, index) => [char, [..."⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁽⁾ⁿⁱ"][index]]));

const LOWERED: Record<string, string> = Object.fromEntries([..."0123456789+-−()"].map((char, index) => [char, [..."₀₁₂₃₄₅₆₇₈₉₊₋₋₍₎"][index]]));

const DROPPED = new Set([
  "allowbreak",
  "nobreakdash",
  "nobreak",
  "relax",
  "noindent",
  "centering",
  "raggedright",
  "par",
  "left",
  "right",
  "begingroup",
  "endgroup",
  "clearpage",
  "newpage",
  "FloatBarrier",
  "item",
  "linewidth",
  "textheight",
  "hfill",
  "quad",
  "qquad",
]);

const DROPPED_WITH_ARG = new Set(["label", "includegraphics", "input", "include", "vspace", "hspace", "index"]);

export const CITES = new Set(["cite", "Cite", "parencite", "Parencite", "textcite", "Textcite", "autocite", "Autocite", "smartcite", "Smartcite", "supercite", "footcite", "footcitetext", "fullcite", "citeauthor", "Citeauthor", "citetitle", "citeyear", "citep", "citet", "nocite"]);

export const PLURAL_CITES = new Set(["cites", "Cites", "parencites", "Parencites", "textcites", "Textcites", "autocites", "Autocites", "footcites", "smartcites", "Smartcites", "supercites"]);

const NAMED_FUNCTIONS = new Set(["ln", "log", "exp", "max", "min", "sin", "cos", "tan", "lim", "arg"]);

const SPACING = new Set([",", ";", ":", " ", "!", "\n", "\t"]);

const ACCENTS = new Set(["'", "`", '"', "^", "~", "=", "."]);

interface Group {
  content: string;
  next: number;
}

function readGroup(src: string, start: number): Group | null {
  if (src[start] !== "{") return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return { content: src.slice(start + 1, i), next: i + 1 };
    }
  }
  return { content: src.slice(start + 1), next: src.length };
}

function readOptional(src: string, start: number): Group | null {
  if (src[start] !== "[") return null;
  const end = src.indexOf("]", start);
  if (end < 0) return null;
  return { content: src.slice(start + 1, end), next: end + 1 };
}

// A command name such as constructor is also a name on Object.prototype, so a table lookup reads only the table's own names.
function own(table: Record<string, string>, name: string): string | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

function stripComments(src: string): string {
  return src.replace(/(^|[^\\])%.*$/gm, "$1");
}

function renderUnits(units: string): string {
  let out = "";
  let glue = true;
  const re = /\\([a-zA-Z]+)|([^\\\s{}]+)/g;
  for (const m of units.matchAll(re)) {
    const name = m[1];
    if (name === undefined) {
      out += m[2];
      continue;
    }
    if (name === "per") {
      out += "/";
      glue = true;
      continue;
    }
    if (name === "squared") {
      out += "²";
      continue;
    }
    if (name === "cubed") {
      out += "³";
      continue;
    }
    const prefix = own(PREFIXES, name);
    const unit = prefix ?? own(UNITS, name) ?? name;
    if (!glue && prefix === undefined && unit !== "%") out += " ";
    out += unit;
    glue = prefix !== undefined;
  }
  return out;
}

function renderQuantity(value: string, units: string): string {
  const unit = renderUnits(units);
  if (unit === "") return value;
  if (unit.startsWith("%") || unit.startsWith("°")) return value + unit;
  return `${value} ${unit}`;
}

function stripLabelPrefix(label: string): string {
  return label.trim().replace(/^(chap|sec|fig|tab|eq):/, "");
}

function render(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      const [text, next] = renderCommand(src, i);
      out += text;
      i = next;
    } else if (c === "{" || c === "}" || c === "$") {
      i++;
    } else if (c === "~") {
      out += " ";
      i++;
    } else if (c === "-" && src.startsWith("---", i)) {
      out += "—";
      i += 3;
    } else if (c === "-" && src.startsWith("--", i)) {
      out += "–";
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function renderCommand(src: string, at: number): [string, number] {
  const first = src[at + 1];
  if (first === undefined) return ["", at + 1];

  if (!/[a-zA-Z]/.test(first)) {
    const after = at + 2;
    if (first === "%" || first === "&" || first === "_" || first === "#" || first === "$" || first === "{" || first === "}") {
      return [first, after];
    }
    if (first === "\\") return [" ", after];
    if (SPACING.has(first)) return [" ", after];
    if (first === "(" || first === ")" || first === "[" || first === "]") return ["", after];
    if (ACCENTS.has(first)) {
      const group = readGroup(src, after);
      if (group) return [render(group.content), group.next];
      return ["", after];
    }
    return ["", after];
  }

  let end = at + 1;
  while (end < src.length && /[a-zA-Z]/.test(src[end])) end++;
  const name = src.slice(at + 1, end);
  const star = src[end] === "*" ? 1 : 0;
  const afterName = end + star;

  if (name === "SI" || name === "SIrange") {
    let p = afterName;
    p = readOptional(src, p)?.next ?? p;
    const a = readGroup(src, p);
    if (!a) return ["", p];
    if (name === "SIrange") {
      const b = readGroup(src, a.next);
      const u = b ? readGroup(src, b.next) : null;
      if (!b || !u) return [render(a.content), a.next];
      return [
        `${render(a.content)}–${render(b.content)} ${renderUnits(u.content)}`.trimEnd(),
        u.next,
      ];
    }
    const u = readGroup(src, a.next);
    if (!u) return [render(a.content), a.next];
    return [renderQuantity(render(a.content), u.content), u.next];
  }
  if (name === "si") {
    const u = readGroup(src, readOptional(src, afterName)?.next ?? afterName);
    return u ? [renderUnits(u.content), u.next] : ["", afterName];
  }
  if (name === "num") {
    const a = readGroup(src, readOptional(src, afterName)?.next ?? afterName);
    return a ? [render(a.content), a.next] : ["", afterName];
  }
  if (name === "ref" || name === "eqref" || name === "autoref" || name === "cref" || name === "pageref") {
    const a = readGroup(src, afterName);
    if (!a) return ["", afterName];
    const labels = a.content.split(",").map(stripLabelPrefix).join(", ");
    return [`[${labels}]`, a.next];
  }
  if (PLURAL_CITES.has(name)) {
    let p = afterName;
    while (src[p] === " ") p++;
    for (let round = 0; round < 2 && src[p] === "("; round++) {
      const close = src.indexOf(")", p);
      if (close < 0) break;
      p = close + 1;
    }
    const keys: string[] = [];
    for (;;) {
      while (src[p] === "[") p = readOptional(src, p)?.next ?? p + 1;
      const group = readGroup(src, p);
      if (!group) break;
      keys.push(...group.content.split(",").map((k) => k.trim()).filter(Boolean));
      p = group.next;
    }
    return [`[${keys.join(", ")}]`, p];
  }
  if (CITES.has(name)) {
    let p = afterName;
    p = readOptional(src, p)?.next ?? p;
    p = readOptional(src, p)?.next ?? p;
    const a = readGroup(src, p);
    if (!a) return ["", p];
    const keys = a.content
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean)
      .join(", ");
    return [name === "nocite" ? "" : `[${keys}]`, a.next];
  }
  if (name === "begin" || name === "end") {
    const a = readGroup(src, afterName);
    return ["", a ? a.next : afterName];
  }
  if (name === "frac" || name === "dfrac") {
    const a = readGroup(src, afterName);
    const b = a ? readGroup(src, a.next) : null;
    if (!a || !b) return ["", a ? a.next : afterName];
    const num = render(a.content);
    const den = render(b.content);
    const wrap = (s: string) => (/^[\w.]+$/.test(s) ? s : `(${s})`);
    return [`${wrap(num)}/${wrap(den)}`, b.next];
  }
  if (name === "sqrt") {
    const a = readGroup(src, readOptional(src, afterName)?.next ?? afterName);
    return a ? [`√(${render(a.content)})`, a.next] : ["√", afterName];
  }
  if (name === "footnote") {
    const a = readGroup(src, afterName);
    return a ? [` (${render(a.content)})`, a.next] : ["", afterName];
  }
  if (name === "href") {
    const url = readGroup(src, afterName);
    const text = url ? readGroup(src, url.next) : null;
    if (url && text) return [render(text.content), text.next];
    return [url ? render(url.content) : "", url ? url.next : afterName];
  }
  if (name === "ensuremath") {
    const a = readGroup(src, afterName);
    if (!a) return ["", afterName];
    return [Object.hasOwn(MATH_GROUPS, a.content) ? MATH_GROUPS[a.content] : render(a.content), a.next];
  }
  // A sub- or superscript that Unicode can write in full keeps its raised or lowered form, so the characters bib.py writes this way come back as themselves.
  if (name === "textsuperscript" || name === "textsubscript") {
    const a = readGroup(src, afterName);
    if (!a) return ["", afterName];
    const forms = name === "textsuperscript" ? RAISED : LOWERED;
    const text = [...render(a.content)];
    return [text.every((char) => Object.hasOwn(forms, char)) ? text.map((char) => forms[char]).join("") : text.join(""), a.next];
  }
  if (DROPPED_WITH_ARG.has(name)) {
    const a = readGroup(src, readOptional(src, afterName)?.next ?? afterName);
    return ["", a ? a.next : afterName];
  }
  if (DROPPED.has(name)) return ["", afterName];
  const symbol = own(SYMBOLS, name) ?? own(PREFIXES, name) ?? own(UNITS, name);
  if (symbol !== undefined) return [symbol, afterName];
  if (Object.hasOwn(LETTERS, name) && !star) return [LETTERS[name], src[afterName] === " " ? afterName + 1 : afterName];
  if (NAMED_FUNCTIONS.has(name)) return [name, afterName];
  const group = readGroup(src, afterName);
  if (group) return [render(group.content), group.next];
  return ["", afterName];
}

export function latexToText(source: string): string {
  try {
    return render(stripComments(source)).replace(/\s+/g, " ").trim();
  } catch {
    return source.replace(/\s+/g, " ").trim();
  }
}

// latexToText keeps raised and lowered forms such as CO₂, so a filter compares compatibility forms and "co2" still finds them.
export function searchFold(text: string): string {
  return text.normalize("NFKD").toLowerCase();
}

export function stripCommentsForParsing(line: string): string {
  return line.replace(/(^|[^\\])%.*$/, "$1");
}
