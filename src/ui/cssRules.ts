// Taking a stylesheet apart as text (no DOM).

export interface CssRule {
  selector: string;
  /** All of it, with the selector. */
  text: string;
}

/** The rules in `css`, without those that start with "@" and what is in them. */
export function splitRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  let depth = 0;
  let start = 0; // of the rule
  let body = 0; // where its "{" is
  // Strings and comments can have any character in them.
  for (const { 0: token, index } of css.matchAll(/"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\/\*[^]*?\*\/|[{};]/g)) {
    if (token === "{") {
      if (depth++ === 0) body = index;
    } else if (token === "}" && depth > 0) {
      if (--depth > 0) continue;
      const selector = withoutComments(css.slice(start, body));
      if (selector && !selector.startsWith("@")) rules.push({ selector, text: `${selector} ${css.slice(body, index + 1)}` });
      start = index + 1;
    } else if (token === ";" && depth === 0) {
      start = index + 1; // "@import" and the like
    }
  }
  return rules;
}

const withoutComments = (text: string) => text.replace(/\/\*[^]*?\*\//g, "").trim();
