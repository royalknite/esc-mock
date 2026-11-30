import React from 'react';
import katex from 'katex';

interface Segment {
  type: 'text' | 'math';
  content: string;
  display?: boolean;
}

const KNOWN_LATEX_CMD_RE =
  /\\(?:frac|dfrac|tfrac|cfrac|sqrt|cbrt|sin|cos|tan|cot|sec|csc|cosec|arcsin|arccos|arctan|arcsec|arccsc|arccot|tg|ctg|cotg|sinh|cosh|tanh|log|ln|lg|exp|lim|sum|prod|int|iint|oint|theta|vartheta|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|times|div|pm|mp|cdot|ast|leq|geq|neq|approx|equiv|propto|infty|partial|nabla|angle|triangle|perp|parallel|cong|sim|therefore|because|implies|iff|forall|exists|in|notin|subset|subseteq|cup|cap|emptyset|vec|hat|bar|overline|underline|left|right|binom|text|mathrm|mathbf|mathbb|operatorname|circ|degree|to|rightarrow|Rightarrow)\b/;

const DOUBLE_ESCAPED_CMD_RE =
  /\\\\(?=(?:frac|dfrac|tfrac|cfrac|sqrt|cbrt|sin|cos|tan|cot|sec|csc|cosec|arcsin|arccos|arctan|arcsec|arccsc|arccot|tg|ctg|cotg|sinh|cosh|tanh|log|ln|lg|exp|lim|sum|prod|int|iint|oint|theta|vartheta|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|times|div|pm|mp|cdot|ast|leq|geq|neq|approx|equiv|propto|infty|partial|nabla|angle|triangle|perp|parallel|cong|sim|therefore|because|implies|iff|forall|exists|in|notin|subset|subseteq|cup|cap|emptyset|vec|hat|bar|overline|underline|left|right|binom|text|mathrm|mathbf|mathbb|operatorname|circ|degree|to|rightarrow|Rightarrow)\b)/g;

const KATEX_MACROS: Record<string, string> = {
  '\\cosec': '\\operatorname{cosec}',
  '\\arcsec': '\\operatorname{arcsec}',
  '\\arccsc': '\\operatorname{arccsc}',
  '\\arccot': '\\operatorname{arccot}',
  '\\tg': '\\tan',
  '\\ctg': '\\cot',
  '\\cotg': '\\cot',
  '\\degree': '^{\\circ}',
  '\\cbrt': '\\sqrt[3]{#1}',
  '\\R': '\\mathbb{R}',
  '\\N': '\\mathbb{N}',
  '\\Z': '\\mathbb{Z}',
  '\\Q': '\\mathbb{Q}',
  '\\C': '\\mathbb{C}',
};

function readBalancedGroup(src: string, startIdx: number, openChar: string, closeChar: string): number {
  if (src[startIdx] !== openChar) return -1;
  let depth = 0;
  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      i++;
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function convertUnicodeRoots(expr: string): string {
  let out = '';
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === '√' || ch === '∛') {
      const isCube = ch === '∛';
      let j = i + 1;
      while (j < expr.length && expr[j] === ' ') j++;
      if (expr[j] === '(') {
        const endParen = readBalancedGroup(expr, j, '(', ')');
        if (endParen > j) {
          const inner = convertUnicodeRoots(expr.slice(j + 1, endParen));
          out += isCube ? `\\sqrt[3]{${inner}}` : `\\sqrt{${inner}}`;
          i = endParen + 1;
          continue;
        }
      } else {
        const simpleMatch = expr
          .slice(j)
          .match(/^([0-9]+(?:\.[0-9]+)?|[a-zA-Z](?:[⁰¹²³⁴⁵⁶⁷⁸⁹]|(?:\^[0-9]+))?)/);
        if (simpleMatch) {
          out += isCube ? `\\sqrt[3]{${simpleMatch[1]}}` : `\\sqrt{${simpleMatch[1]}}`;
          i = j + simpleMatch[1].length;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function replaceCbrtCommands(expr: string): string {
  let out = '';
  let i = 0;
  while (i < expr.length) {
    if (expr.startsWith('\\cbrt', i) && !/[a-zA-Z]/.test(expr[i + 5] || '')) {
      let j = i + 5;
      while (j < expr.length && expr[j] === ' ') j++;
      if (expr[j] === '{') {
        const endBrace = readBalancedGroup(expr, j, '{', '}');
        if (endBrace > j) {
          const inner = replaceCbrtCommands(expr.slice(j + 1, endBrace));
          out += `\\sqrt[3]{${inner}}`;
          i = endBrace + 1;
          continue;
        }
      } else {
        const tokMatch = expr.slice(j).match(/^([a-zA-Z0-9]+)/);
        if (tokMatch) {
          out += `\\sqrt[3]{${tokMatch[1]}}`;
          i = j + tokMatch[1].length;
          continue;
        }
      }
    }
    out += expr[i];
    i++;
  }
  return out;
}

function replaceUnicodeMathInsideLatex(expr: string): string {
  const normalized = replaceCbrtCommands(
    convertUnicodeRoots(expr.replace(DOUBLE_ESCAPED_CMD_RE, '\\'))
  );

  return normalized
    .replace(/⁻¹/g, '^{-1}')
    .replace(/⁰/g, '^{0}')
    .replace(/¹/g, '^{1}')
    .replace(/²/g, '^{2}')
    .replace(/³/g, '^{3}')
    .replace(/⁴/g, '^{4}')
    .replace(/⁵/g, '^{5}')
    .replace(/⁶/g, '^{6}')
    .replace(/⁷/g, '^{7}')
    .replace(/⁸/g, '^{8}')
    .replace(/⁹/g, '^{9}')
    .replace(/°/g, '^{\\circ}')
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
    .replace(/±/g, '\\pm ')
    .replace(/≤/g, '\\leq ')
    .replace(/≥/g, '\\geq ')
    .replace(/≠/g, '\\neq ')
    .replace(/≈/g, '\\approx ')
    .replace(/∞/g, '\\infty ')
    .replace(/→/g, '\\to ')
    .replace(/⇒/g, '\\Rightarrow ')
    .replace(/↔/g, '\\leftrightarrow ')
    .replace(/∈/g, '\\in ')
    .replace(/∉/g, '\\notin ')
    .replace(/∪/g, '\\cup ')
    .replace(/∩/g, '\\cap ')
    .replace(/∠/g, '\\angle ')
    .replace(/△/g, '\\triangle ')
    .replace(/⊥/g, '\\perp ')
    .replace(/∥/g, '\\parallel ')
    .replace(/∴/g, '\\therefore ')
    .replace(/∵/g, '\\because ')
    .replace(/θ/g, '\\theta ')
    .replace(/α/g, '\\alpha ')
    .replace(/β/g, '\\beta ')
    .replace(/γ/g, '\\gamma ')
    .replace(/δ/g, '\\delta ')
    .replace(/π/g, '\\pi ')
    .replace(/λ/g, '\\lambda ')
    .replace(/μ/g, '\\mu ')
    .replace(/σ/g, '\\sigma ')
    .replace(/φ/g, '\\phi ')
    .replace(/ω/g, '\\omega ')
    .replace(/Δ/g, '\\Delta ')
    .replace(/Σ/g, '\\Sigma ')
    .replace(/Ω/g, '\\Omega ')
    // Normalize \sqrt [3] {x} -> \sqrt[3]{x}
    .replace(/\\sqrt\s*\[\s*([^\]]+?)\s*\]\s*\{/g, '\\sqrt[$1]{')
    // Normalize \cosec, \degree if used directly
    .replace(/\\cosec\b/g, '\\operatorname{cosec}')
    .replace(/\\arcsec\b/g, '\\operatorname{arcsec}')
    .replace(/\\arccsc\b/g, '\\operatorname{arccsc}')
    .replace(/\\arccot\b/g, '\\operatorname{arccot}')
    .replace(/\\tg\b/g, '\\tan')
    .replace(/\\ctg\b/g, '\\cot')
    .replace(/\\cotg\b/g, '\\cot')
    .replace(/\\degree\b/g, '^{\\circ}');
}

/**
 * Converts standalone Unicode roots (√(...), ∛(...)) and bare LaTeX expressions
 * in plain text into math segments.
 */
function parsePlainChunkForImplicitMath(rawText: string): Segment[] {
  const text = rawText.replace(DOUBLE_ESCAPED_CMD_RE, '\\');
  const out: Segment[] = [];
  let i = 0;
  let buffer = '';

  const flushBuffer = () => {
    if (buffer) {
      out.push({ type: 'text', content: buffer });
      buffer = '';
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // 1. Escaped dollar sign \$ -> literal "$"
    if (ch === '\\' && text[i + 1] === '$') {
      buffer += '$';
      i += 2;
      continue;
    }

    // 2. Unicode square root √ or cube root ∛
    if (ch === '√' || ch === '∛') {
      const isCube = ch === '∛';
      let j = i + 1;
      while (j < text.length && text[j] === ' ') j++;

      if (text[j] === '(') {
        const endParen = readBalancedGroup(text, j, '(', ')');
        if (endParen > j) {
          flushBuffer();
          const inner = replaceUnicodeMathInsideLatex(text.slice(j + 1, endParen));
          out.push({
            type: 'math',
            content: isCube ? `\\sqrt[3]{${inner}}` : `\\sqrt{${inner}}`,
            display: false,
          });
          i = endParen + 1;
          continue;
        }
      } else {
        const simpleMatch = text
          .slice(j)
          .match(/^([0-9]+(?:\.[0-9]+)?|[a-zA-Z](?:[⁰¹²³⁴⁵⁶⁷⁸⁹]|(?:\^[0-9]+))?)/);
        if (simpleMatch) {
          flushBuffer();
          const inner = replaceUnicodeMathInsideLatex(simpleMatch[1]);
          out.push({
            type: 'math',
            content: isCube ? `\\sqrt[3]{${inner}}` : `\\sqrt{${inner}}`,
            display: false,
          });
          i = j + simpleMatch[1].length;
          continue;
        }
      }
    }

    // 3. Unwrapped LaTeX command starting with backslash
    if (ch === '\\') {
      const slice = text.slice(i);
      const cmdMatch = slice.match(/^(\\[a-zA-Z]+)/);
      if (cmdMatch && KNOWN_LATEX_CMD_RE.test(cmdMatch[1])) {
        let end = i + cmdMatch[1].length;
        while (end < text.length) {
          let k = end;
          while (k < text.length && text[k] === ' ') k++;

          const next = text[k];
          if (next === '{') {
            const closeIdx = readBalancedGroup(text, k, '{', '}');
            if (closeIdx > k) {
              end = closeIdx + 1;
              continue;
            }
            break;
          }
          if (next === '[') {
            const closeIdx = readBalancedGroup(text, k, '[', ']');
            if (closeIdx > k) {
              end = closeIdx + 1;
              continue;
            }
            break;
          }
          if (next === '^' || next === '_') {
            k++;
            while (k < text.length && text[k] === ' ') k++;
            if (text[k] === '{') {
              const closeIdx = readBalancedGroup(text, k, '{', '}');
              if (closeIdx > k) {
                end = closeIdx + 1;
                continue;
              }
            } else if (k < text.length && /[a-zA-Z0-9°]/.test(text[k])) {
              end = k + 1;
              continue;
            }
            break;
          }
          if (next === '(') {
            const closeIdx = readBalancedGroup(text, k, '(', ')');
            if (closeIdx > k) {
              end = closeIdx + 1;
              continue;
            }
            break;
          }
          if (next === '\\') {
            const subCmd = text.slice(k).match(/^(\\[a-zA-Z]+)/);
            if (subCmd && KNOWN_LATEX_CMD_RE.test(subCmd[1])) {
              end = k + subCmd[1].length;
              continue;
            }
            break;
          }
          if (next === '°' || next === '²' || next === '³' || next === '⁻¹') {
            end = k + 1;
            continue;
          }
          if (text.startsWith('⁻¹', k)) {
            end = k + 2;
            continue;
          }
          const opMatch = text
            .slice(k)
            .match(
              /^([+\-=<>/×÷±θπαβγ]|(?:\d+(?:\.\d+)?)|(?:[a-zA-Z](?![a-zA-Z])))(?=\s|$|[+\-=<>/×÷±^_{}()[\]°²³.,;?!])/
            );
          if (opMatch) {
            if (opMatch[1] === '.' || opMatch[1] === ',') break;
            end = k + opMatch[1].length;
            continue;
          }
          break;
        }

        flushBuffer();
        const rawLatex = replaceUnicodeMathInsideLatex(text.slice(i, end).trim());
        out.push({ type: 'math', content: rawLatex, display: false });
        i = end;
        continue;
      }
    }

    buffer += ch;
    i++;
  }

  flushBuffer();
  return out;
}

export function splitTextAndMath(input: string): Segment[] {
  if (!input) return [];

  // Normalize double-escaped \[...\] and \(...\) if present
  const src = input.replace(/\\\\([\[\]\(\)])/g, '\\$1');

  const segments: Segment[] = [];
  let plainStart = 0;
  let i = 0;

  const pushPlain = (endIdx: number) => {
    if (endIdx > plainStart) {
      segments.push(...parsePlainChunkForImplicitMath(src.slice(plainStart, endIdx)));
    }
  };

  while (i < src.length) {
    // Skip escaped chars (including \$)
    if (src[i] === '\\' && i + 1 < src.length) {
      const next = src[i + 1];
      if (next === '[' || next === '(') {
        const closeToken = next === '[' ? '\\]' : '\\)';
        const closeIdx = src.indexOf(closeToken, i + 2);
        if (closeIdx !== -1) {
          pushPlain(i);
          const tex = src.slice(i + 2, closeIdx).trim();
          segments.push({
            type: 'math',
            content: replaceUnicodeMathInsideLatex(tex),
            display: next === '[',
          });
          i = closeIdx + 2;
          plainStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    if (src[i] === '$') {
      // Display $$...$$
      if (src[i + 1] === '$') {
        const closeIdx = src.indexOf('$$', i + 2);
        if (closeIdx !== -1) {
          pushPlain(i);
          const tex = src.slice(i + 2, closeIdx).trim();
          segments.push({
            type: 'math',
            content: replaceUnicodeMathInsideLatex(tex),
            display: true,
          });
          i = closeIdx + 2;
          plainStart = i;
          continue;
        }
      } else {
        // Inline $...$ (single line, allows interior whitespace like "$ \frac{1}{2} $", guards currency)
        let j = i + 1;
        let closeIdx = -1;
        while (j < src.length && src[j] !== '\n') {
          if (src[j] === '\\' && j + 1 < src.length) {
            j += 2;
            continue;
          }
          if (src[j] === '$') {
            closeIdx = j;
            break;
          }
          j++;
        }

        if (closeIdx > i + 1) {
          const inner = src.slice(i + 1, closeIdx);
          const trimmed = inner.trim();
          const looksLikeCurrencyGap =
            /^\d[\d,.]*\s+[a-zA-Z]/.test(trimmed) && !/[\\^_{}=+\-*/√∛<>]/.test(trimmed);

          if (trimmed.length > 0 && !looksLikeCurrencyGap) {
            pushPlain(i);
            segments.push({
              type: 'math',
              content: replaceUnicodeMathInsideLatex(trimmed),
              display: false,
            });
            i = closeIdx + 1;
            plainStart = i;
            continue;
          }
        }
      }
    }

    i++;
  }

  pushPlain(src.length);
  return segments;
}

export function hasMathSyntax(text: string): boolean {
  if (!text) return false;
  if (/\$\$?[^$\n]+\$\$?|\\{1,2}\[[\s\S]+\\{1,2}\]|\\{1,2}\([\s\S]+\\{1,2}\)|[√∛]/.test(text)) {
    return true;
  }
  return KNOWN_LATEX_CMD_RE.test(text.replace(DOUBLE_ESCAPED_CMD_RE, '\\'));
}

function renderKatexHtml(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: true,
      macros: KATEX_MACROS,
    });
  } catch {
    return latex;
  }
}

interface MathTextProps {
  text: string;
  className?: string;
  preserveNewlines?: boolean;
}

export const MathText: React.FC<MathTextProps> = ({ text, className = '', preserveNewlines = false }) => {
  if (!text) return null;

  if (!hasMathSyntax(text)) {
    if (preserveNewlines) {
      return <span className={`whitespace-pre-wrap ${className}`}>{text}</span>;
    }
    return <span className={className}>{text}</span>;
  }

  const segments = splitTextAndMath(text);

  return (
    <span className={`${preserveNewlines ? 'whitespace-pre-wrap ' : ''}${className}`}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <React.Fragment key={idx}>{seg.content}</React.Fragment>;
        }
        const html = renderKatexHtml(seg.content, Boolean(seg.display));
        return (
          <span
            key={idx}
            className={`math-inline-node ${seg.display ? 'math-display-node' : ''}`}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      })}
    </span>
  );
};
