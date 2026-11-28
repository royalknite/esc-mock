import React from 'react';
import katex from 'katex';

interface Segment {
  type: 'text' | 'math';
  content: string;
  display?: boolean;
}

const KNOWN_LATEX_CMD_RE =
  /\\(?:frac|dfrac|tfrac|cfrac|sqrt|cbrt|sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim|sum|prod|int|iint|oint|theta|vartheta|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|times|div|pm|mp|cdot|ast|leq|geq|neq|approx|equiv|propto|infty|partial|nabla|angle|triangle|perp|parallel|cong|sim|therefore|because|implies|iff|forall|exists|in|notin|subset|subseteq|cup|cap|emptyset|vec|hat|bar|overline|underline|left|right|binom|text|mathrm|mathbf|circ|degree)\b/;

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
        const simpleMatch = expr.slice(j).match(/^([0-9]+(?:\.[0-9]+)?|[a-zA-Z](?:[²³]|(?:\^[0-9]+))?)/);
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

function replaceUnicodeMathInsideLatex(expr: string): string {
  return convertUnicodeRoots(expr)
    .replace(/²/g, '^{2}')
    .replace(/³/g, '^{3}')
    .replace(/¹/g, '^{1}')
    .replace(/⁰/g, '^{0}')
    .replace(/°/g, '^{\\circ}')
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
    .replace(/±/g, '\\pm ')
    .replace(/≤/g, '\\leq ')
    .replace(/≥/g, '\\geq ')
    .replace(/≠/g, '\\neq ')
    .replace(/≈/g, '\\approx ')
    .replace(/∞/g, '\\infty ')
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
    .replace(/Ω/g, '\\Omega ');
}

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

/**
 * Converts standalone Unicode roots like √(...) or ∛(...) and bare LaTeX expressions
 * in plain text into math segments so teachers don't have to wrap every formula in $...$.
 */
function parsePlainChunkForImplicitMath(text: string): Segment[] {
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

    // 1. Unicode square root √ or cube root ∛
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
        const simpleMatch = text.slice(j).match(/^([0-9]+(?:\.[0-9]+)?|[a-zA-Z](?:[²³]|(?:\^[0-9]+))?)/);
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

    // 2. Unwrapped LaTeX command starting with backslash
    if (ch === '\\') {
      const slice = text.slice(i);
      const cmdMatch = slice.match(/^(\\[a-zA-Z]+)/);
      if (cmdMatch && KNOWN_LATEX_CMD_RE.test(cmdMatch[1])) {
        let end = i + cmdMatch[1].length;
        // Consume chained LaTeX arguments, superscripts, subscripts, operators, and numbers
        while (end < text.length) {
          // Skip optional spaces before {, [, ^, _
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
          // Single-token math operators & short numeric/variable continuations
          const opMatch = text.slice(k).match(/^([+\-=<>/×÷±]|(?:\d+(?:\.\d+)?)|(?:[a-zA-Z](?![a-zA-Z])))(?=\s|$|[+\-=<>/×÷±^_{}()[\].,;?!])/);
          if (opMatch) {
            // Stop if a period is sentence-ending rather than decimal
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

  const segments: Segment[] = [];
  // Match explicit $$...$$, \[...\], \(...\), or $...$ (non-greedy, single-line for $...$)
  const explicitRegex = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?!\s)([^\n$]+?)(?<!\s)\$/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = explicitRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const plainPart = input.slice(lastIndex, match.index);
      segments.push(...parsePlainChunkForImplicitMath(plainPart));
    }

    const displayTex = match[1] ?? match[2];
    const inlineTex = match[3] ?? match[4];

    if (displayTex !== undefined) {
      segments.push({
        type: 'math',
        content: replaceUnicodeMathInsideLatex(displayTex.trim()),
        display: true,
      });
    } else if (inlineTex !== undefined) {
      segments.push({
        type: 'math',
        content: replaceUnicodeMathInsideLatex(inlineTex.trim()),
        display: false,
      });
    }

    lastIndex = explicitRegex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push(...parsePlainChunkForImplicitMath(input.slice(lastIndex)));
  }

  return segments;
}

export function hasMathSyntax(text: string): boolean {
  if (!text) return false;
  if (/\$\$?[^$\n]+\$\$?|\\\[[\s\S]+\\\]|\\\([\s\S]+\\\)|[√∛]/.test(text)) return true;
  return KNOWN_LATEX_CMD_RE.test(text);
}

function renderKatexHtml(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: true,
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

  // Fast path if no math syntax at all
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
