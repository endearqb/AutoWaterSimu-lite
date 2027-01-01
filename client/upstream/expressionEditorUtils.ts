// Adapted from endearqb/AutoWaterSimu 1af043a7, frontend/src/components/UDM.
// See LICENSE-AutoWaterSimu. Syntax is checked against core/numpy_core/udm.py.
export type ExpressionCellType = "rateExpr" | "stoich"

export type ExpressionTokenType =
  | "identifier"
  | "number"
  | "operator"
  | "paren"
  | "comma"
  | "whitespace"
  | "unknown"

export type ExpressionTokenRole =
  | "component"
  | "parameter"
  | "function"
  | "constant"
  | "unknownSymbol"
  | "number"
  | "operator"
  | "punctuation"
  | "text"
  | "unknownChar"

export interface ExpressionToken {
  type: ExpressionTokenType
  value: string
  start: number
  end: number
}

export interface DecoratedExpressionToken extends ExpressionToken {
  role: ExpressionTokenRole
  color: string
}

export interface ExpressionIssue {
  code: string
  message: string
  severity: "warning"
  meta?: {
    symbols?: string[]
    pairs?: string[]
    name?: string
    count?: string
  }
}

export interface ExpressionAnalysisResult {
  tokens: DecoratedExpressionToken[]
  issues: ExpressionIssue[]
}

interface AnalyzeExpressionOptions {
  cellType: ExpressionCellType
  componentNames: string[]
  parameterNames: string[]
  singleBasis?: boolean
}

// The matrix, transfer preview and insertion buttons all use the same signatures.
type Arity = readonly [min: number, max: number]
const FUNCTIONS = new Map<string, Arity>([
  ["exp", [1, 1]],
  ["log", [1, 1]],
  ["sqrt", [1, 1]],
  ["abs", [1, 1]],
  ["min", [1, Infinity]],
  ["max", [1, Infinity]],
  ["clip", [2, 3]],
  ["pow", [2, 2]],
  ["where", [3, 3]],
])

// The v1 dimension checker in host/_aw_udm_validate.py accepts a smaller subset.
const SINGLE_BASIS = new Map(FUNCTIONS)
SINGLE_BASIS.delete("where")
SINGLE_BASIS.set("min", [2, Infinity])
SINGLE_BASIS.set("max", [2, Infinity])
SINGLE_BASIS.set("clip", [3, 3])

export const functionNames = (singleBasis = false) =>
  Array.from((singleBasis ? SINGLE_BASIS : FUNCTIONS).keys())

const RESERVED_CONSTANTS = new Set(["pi", "e"])
const COMPARISONS = new Set(["<", "<=", ">", ">="])
const OPERATORS = new Set(["+", "-", "*", "/", "**", ...COMPARISONS])

const HASH_COLOR_PALETTE = [
  "blue.600",
  "teal.600",
  "green.600",
  "orange.600",
  "pink.600",
  "cyan.600",
  "purple.600",
  "red.600",
  "yellow.700",
]

const tokenRoleColorMap: Record<ExpressionTokenRole, string> = {
  component: "blue.600",
  parameter: "teal.600",
  function: "purple.600",
  constant: "gray.700",
  unknownSymbol: "orange.600",
  number: "cyan.700",
  operator: "fg.muted",
  punctuation: "fg.muted",
  text: "fg",
  unknownChar: "red.600",
}

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9"

const isIdentifierStart = (ch: string): boolean =>
  (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_"

const isIdentifierPart = (ch: string): boolean =>
  isIdentifierStart(ch) || isDigit(ch)

// Python numeric literals are a single token, including the sign of an exponent.
const numberLiteral = /(?:0[xX](?:_?[\da-fA-F])+|0[bB](?:_?[01])+|0[oO](?:_?[0-7])+|(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?)/y

const hashString = (value: string): number => {
  let hash = 0
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0
  }
  return hash
}

const getStableSymbolColor = (symbol: string): string => {
  const index = hashString(symbol) % HASH_COLOR_PALETTE.length
  return HASH_COLOR_PALETTE[index]
}

export const tokenizeExpression = (input: string): ExpressionToken[] => {
  const text = input || ""
  const tokens: ExpressionToken[] = []
  let index = 0

  while (index < text.length) {
    const ch = text[index]
    const start = index

    if (/\s/.test(ch)) {
      index += 1
      while (index < text.length && /\s/.test(text[index])) {
        index += 1
      }
      tokens.push({
        type: "whitespace",
        value: text.slice(start, index),
        start,
        end: index,
      })
      continue
    }

    if (isIdentifierStart(ch)) {
      index += 1
      while (index < text.length && isIdentifierPart(text[index])) {
        index += 1
      }
      tokens.push({
        type: "identifier",
        value: text.slice(start, index),
        start,
        end: index,
      })
      continue
    }

    numberLiteral.lastIndex = index
    const literal = numberLiteral.exec(text)
    if (literal) {
      index = numberLiteral.lastIndex
      tokens.push({ type: "number", value: literal[0], start, end: index })
      continue
    }

    const pair = text.slice(index, index + 2)
    if (OPERATORS.has(pair) || OPERATORS.has(ch)) {
      index += OPERATORS.has(pair) ? 2 : 1
      tokens.push({
        type: "operator",
        value: text.slice(start, index),
        start,
        end: index,
      })
      continue
    }

    if (ch === "(" || ch === ")") {
      index += 1
      tokens.push({
        type: "paren",
        value: ch,
        start,
        end: index,
      })
      continue
    }

    if (ch === ",") {
      index += 1
      tokens.push({
        type: "comma",
        value: ch,
        start,
        end: index,
      })
      continue
    }

    index += 1
    tokens.push({
      type: "unknown",
      value: ch,
      start,
      end: index,
    })
  }

  return tokens
}

// Use the same numeric boundaries for the parameter usage list and for renames.
// In particular, renaming E or e3 must never change 1E-3 or 1e3.
export const symbolsOf = (expr: string) => new Set(
  tokenizeExpression(expr).filter(t => t.type === "identifier").map(t => t.value),
)

export const renameSymbol = (expr: string, from: string, to: string) =>
  tokenizeExpression(expr).map(t => t.type === "identifier" && t.value === from ? to : t.value).join("")

const buildParenthesisIssues = (
  tokens: ExpressionToken[],
): ExpressionIssue[] => {
  const stack: number[] = []
  const issues: ExpressionIssue[] = []

  tokens.forEach((token) => {
    if (token.type !== "paren") return
    if (token.value === "(") {
      stack.push(token.start)
      return
    }
    if (stack.length === 0) {
      issues.push({
        code: "UNMATCHED_RIGHT_PAREN",
        message: "",
        severity: "warning",
      })
      return
    }
    stack.pop()
  })

  if (stack.length > 0) {
    issues.push({
      code: "UNMATCHED_LEFT_PAREN",
      message: "",
      severity: "warning",
    })
  }

  return issues
}

const warning = (code: string, meta?: ExpressionIssue["meta"]): ExpressionIssue =>
  ({ code, severity: "warning", message: "", meta })

// Each parenthesized expression and each argument can contain its own comparison.
// Only check structure here. The host still checks dimensions, domains and limits.
function syntaxIssue(
  tokens: DecoratedExpressionToken[],
  singleBasis: boolean,
): ExpressionIssue | undefined {
  const terms = tokens.filter(t => t.type !== "whitespace")
  const functions = singleBasis ? SINGLE_BASIS : FUNCTIONS
  const groups: { name?: string; commas: number; compared: boolean }[] = [
    { commas: 0, compared: false },
  ]
  let needsValue = true
  for (const [i, token] of terms.entries()) {
    const { value, type, role } = token
    const previous = terms[i - 1]
    const group = groups[groups.length - 1]
    const invalid = () => warning("INVALID_SYNTAX", { symbols: [value] })
    if (singleBasis && (value === "where" || COMPARISONS.has(value))) {
      return warning("REQUIRES_MULTI_BASIS")
    }
    if (type === "operator") {
      if (needsValue && value !== "+" && value !== "-") return invalid()
      if (COMPARISONS.has(value)) {
        if (group.compared) return warning("CHAINED_COMPARISON")
        group.compared = true
      }
      needsValue = true
    } else if (type === "comma") {
      if (!group.name || needsValue) return invalid()
      group.commas++
      group.compared = false
      needsValue = true
    } else if (value === ")") {
      // Parentheses have already been balanced. Python allows a final call comma.
      if (needsValue && (!group.name || !["(", ","].includes(previous.value))) return invalid()
      if (group.name) {
        const count = group.commas + (needsValue ? 0 : 1)
        const [min, max] = functions.get(group.name)!
        if (count < min || count > max) {
          return warning("FUNCTION_ARITY", {
            name: group.name,
            count: min === max ? String(min) : max === Infinity ? "≥" + min : min + "–" + max,
          })
        }
      }
      groups.pop()
      needsValue = false
    } else if (!needsValue) {
      return warning("MISSING_OPERATOR_BETWEEN_SYMBOLS", { pairs: [previous.value + " " + value] })
    } else if (role === "function") {
      if (terms[i + 1]?.value !== "(") return invalid()
    } else if (value === "(") {
      const name = previous?.role === "function" ? previous.value : undefined
      groups.push({ name, commas: 0, compared: false })
    } else {
      if (type === "number") {
        const digits = value.replaceAll("_", "")
        if (!Number.isFinite(Number(digits)) || /^0\d*[1-9]\d*$/.test(digits)) {
          return warning("INVALID_NUMBER", { symbols: [value] })
        }
      }
      needsValue = false
    }
  }
  if (needsValue) return warning("INVALID_SYNTAX", { symbols: [terms[terms.length - 1].value] })
}

export const analyzeExpression = (
  expression: string,
  options: AnalyzeExpressionOptions,
): ExpressionAnalysisResult => {
  const input = expression || ""
  const tokens = tokenizeExpression(input)

  const componentSet = new Set(
    options.componentNames.map((name) => name.trim()).filter(Boolean),
  )
  const parameterSet = new Set(
    options.parameterNames.map((name) => name.trim()).filter(Boolean),
  )

  const issues: ExpressionIssue[] = []
  const unknownSymbols = new Set<string>()
  const stoichComponentRefs = new Set<string>()
  const unknownChars = new Set<string>()

  const decoratedTokens: DecoratedExpressionToken[] = tokens.map((token) => {
    if (token.type === "whitespace") {
      return { ...token, role: "text", color: tokenRoleColorMap.text }
    }

    if (token.type === "number") {
      return { ...token, role: "number", color: tokenRoleColorMap.number }
    }

    if (token.type === "operator") {
      return { ...token, role: "operator", color: tokenRoleColorMap.operator }
    }

    if (token.type === "paren" || token.type === "comma") {
      return {
        ...token,
        role: "punctuation",
        color: tokenRoleColorMap.punctuation,
      }
    }

    if (token.type === "unknown") {
      unknownChars.add(token.value)
      return {
        ...token,
        role: "unknownChar",
        color: tokenRoleColorMap.unknownChar,
      }
    }

    const symbol = token.value
    if (FUNCTIONS.has(symbol)) {
      return { ...token, role: "function", color: tokenRoleColorMap.function }
    }
    if (RESERVED_CONSTANTS.has(symbol)) {
      return { ...token, role: "constant", color: tokenRoleColorMap.constant }
    }
    if (componentSet.has(symbol)) {
      if (options.cellType === "stoich") {
        stoichComponentRefs.add(symbol)
      }
      return {
        ...token,
        role: "component",
        color: getStableSymbolColor(symbol),
      }
    }
    if (parameterSet.has(symbol)) {
      return {
        ...token,
        role: "parameter",
        color: getStableSymbolColor(symbol),
      }
    }

    unknownSymbols.add(symbol)
    return {
      ...token,
      role: "unknownSymbol",
      color: tokenRoleColorMap.unknownSymbol,
    }
  })

  if (!input.trim()) {
    issues.push({
      code: "EMPTY_EXPRESSION",
      message: "",
      severity: "warning",
    })
  }

  buildParenthesisIssues(tokens).forEach((issue) => issues.push(issue))

  if (unknownChars.size > 0) {
    const symbols = Array.from(unknownChars)
    issues.push({
      code: "UNKNOWN_CHAR",
      message: "",
      severity: "warning",
      meta: {
        symbols,
      },
    })
  }

  if (unknownSymbols.size > 0) {
    const symbols = Array.from(unknownSymbols).sort()
    issues.push({
      code: "UNKNOWN_SYMBOL",
      message: "",
      severity: "warning",
      meta: {
        symbols,
      },
    })
  }

  if (stoichComponentRefs.size > 0) {
    const symbols = Array.from(stoichComponentRefs).sort()
    issues.push({
      code: "STOICH_COMPONENT_REF",
      message: "",
      severity: "warning",
      meta: {
        symbols,
      },
    })
  }

  if (!issues.length) {
    const issue = syntaxIssue(decoratedTokens, !!options.singleBasis)
    if (issue) issues.push(issue)
  }

  return {
    tokens: decoratedTokens,
    issues,
  }
}
