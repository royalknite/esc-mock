import { Question, ParseResult, ParseWarning } from '../types';

/**
 * Marks indices inside explicit math blocks ($$...$$, \[...\], \(...\), $...$)
 * so markdown cleanup and option-splitting never touch math syntax.
 */
function buildMathMask(text: string): boolean[] {
  const mask = new Array<boolean>(text.length).fill(false);
  let i = 0;

  while (i < text.length) {
    // Escaped character
    if (text[i] === '\\' && i + 1 < text.length) {
      const next = text[i + 1];
      if (next === '[' || next === '(') {
        const closeToken = next === '[' ? '\\]' : '\\)';
        const closeIdx = text.indexOf(closeToken, i + 2);
        if (closeIdx !== -1) {
          for (let k = i; k < closeIdx + 2; k++) mask[k] = true;
          i = closeIdx + 2;
          continue;
        }
      }
      i += 2;
      continue;
    }

    if (text[i] === '$') {
      if (text[i + 1] === '$') {
        const closeIdx = text.indexOf('$$', i + 2);
        if (closeIdx !== -1) {
          for (let k = i; k < closeIdx + 2; k++) mask[k] = true;
          i = closeIdx + 2;
          continue;
        }
      } else {
        // Single-line $...$ (skip likely currency like "$50 and $100")
        let j = i + 1;
        let foundClose = -1;
        while (j < text.length && text[j] !== '\n') {
          if (text[j] === '\\' && j + 1 < text.length) {
            j += 2;
            continue;
          }
          if (text[j] === '$') {
            foundClose = j;
            break;
          }
          j++;
        }
        if (foundClose > i + 1) {
          const inner = text.slice(i + 1, foundClose);
          const looksLikeCurrencyGap = /^\d[\d,.]*\s+[a-zA-Z]/.test(inner) && !/[\\^_{}=+\-*/√∛<>]/.test(inner);
          if (!looksLikeCurrencyGap && inner.trim().length > 0) {
            for (let k = i; k <= foundClose; k++) mask[k] = true;
            i = foundClose + 1;
            continue;
          }
        }
      }
    }

    i++;
  }

  return mask;
}

/**
 * Strips markdown bold/underline (**...**, __...__) and backtick code spans
 * ONLY outside math delimiters, leaving LaTeX *, ^, _ completely untouched.
 */
function stripMarkdownOutsideMath(text: string): string {
  const mask = buildMathMask(text);
  let out = '';
  let i = 0;

  while (i < text.length) {
    if (mask[i]) {
      out += text[i];
      i++;
      continue;
    }
    if ((text.startsWith('**', i) || text.startsWith('__', i))) {
      i += 2;
      continue;
    }
    if (text[i] === '`') {
      i += 1;
      continue;
    }
    out += text[i];
    i++;
  }

  return out.replace(/[ \t]+\n/g, '\n').trim();
}

/**
 * Cleans LLM markdown wrappers on each line (code fences, blockquotes, headings, bullets around option labels)
 * while keeping LaTeX intact.
 */
function preprocessLLMText(rawContent: string): string {
  const lines = rawContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const cleanedLines: string[] = [];

  for (const rawLine of lines) {
    // Drop markdown code-fence lines (```txt, ```markdown, ```) without dropping content inside
    if (/^\s*```/.test(rawLine)) continue;
    // Drop markdown horizontal rules (---, ***, ___)
    if (/^\s*[-*_]{3,}\s*$/.test(rawLine)) continue;

    let line = rawLine.replace(/^\s*>\s?/, '');
    // Strip markdown heading hashes (#, ##, ###) at line start
    line = line.replace(/^\s*#{1,6}\s+/, '');
    cleanedLines.push(line);
  }

  return cleanedLines.join('\n');
}

function normalizeOptionLines(blockText: string): string {
  return blockText
    .split('\n')
    .map((line) => {
      // Turn "- **(A)** text", "* **A.** text", "• A) text" into clean "(A) text" / "A. text"
      let l = line.replace(/^\s*(?:[-*•]\s+)(?=(?:\*\*|__)?(?:[\(\[]?[A-Ea-eक-घ][\)\]\.]|\s*[\(\[]))/, '');
      l = l.replace(
        /^(\s*)(?:\*\*|__)\s*([\(\[]?[A-Ea-eक-घ][\)\]\.])\s*(?:\*\*|__)/,
        '$1$2'
      );
      l = l.replace(
        /^(\s*[\(\[])(?:\*\*|__)([A-Ea-eक-घ])(?:\*\*|__)([\)\]])/,
        '$1$2$3'
      );
      return l;
    })
    .join('\n');
}

/**
 * Robust TXT parser for MCQ questions supporting English, Hindi, LaTeX math,
 * and outputs from ChatGPT, Gemini, DeepSeek, and Claude.
 */
export function parseMCQText(rawContent: string): ParseResult {
  const warnings: ParseWarning[] = [];
  const questions: Question[] = [];

  if (!rawContent || !rawContent.trim()) {
    return {
      questions: [],
      warnings: [],
      totalParsed: 0,
      success: true,
    };
  }

  const content = preprocessLLMText(rawContent);
  const lines = content.split('\n');
  const blocks: { qNumStr: string; lines: string[] }[] = [];
  let currentBlock: { qNumStr: string; lines: string[] } | null = null;
  const preambleLines: string[] = [];

  let inDisplayMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Track multiline $$...$$ or \[...\] blocks so numbered expressions inside display math aren't split
    const dollarToggleCount = (trimmed.match(/\$\$/g) || []).length;
    const opensBracket = trimmed.includes('\\[') && !trimmed.includes('\\]');
    const closesBracket = trimmed.includes('\\]') && !trimmed.includes('\\[');

    let match: RegExpMatchArray | null = null;
    if (!inDisplayMath) {
      const strippedLinePrefix = line
        .replace(/^\s*(?:[-*•]\s+)?/, '')
        .replace(/^(\*{1,2}|_{1,2})(?=(?:Q(?:uestion)?|प्रश्न|[0-9०-९]))/i, '');

      match =
        strippedLinePrefix.match(
          /^\s*(?:(?:Q(?:uestion)?(?:\s*No\.?)?|प्रश्न)\s*[\.:#]?\s*)?([1-9][0-9]{0,3}|[०-९]{1,4})(?:\*{1,2}|_{1,2})?\s*(?:[\)\:\—]|\.(?!\d)|\-\s+)(?:\*{1,2}|_{1,2})?\s*(.*)$/i
        ) ||
        strippedLinePrefix.match(
          /^\s*(?:Q(?:uestion)?(?:\s*No\.?)?|प्रश्न)\s*([1-9][0-9]{0,3}|[०-९]{1,4})(?:\*{1,2}|_{1,2})?\s*$/i
        );
    }

    if (match) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = { qNumStr: match[1], lines: [match[2] ?? ''] };
    } else if (currentBlock) {
      currentBlock.lines.push(line);
    } else if (trimmed) {
      preambleLines.push(line);
    }

    if (dollarToggleCount % 2 === 1) inDisplayMath = !inDisplayMath;
    else if (opensBracket) inDisplayMath = true;
    else if (closesBracket) inDisplayMath = false;
  }

  if (currentBlock) blocks.push(currentBlock);

  if (blocks.length === 0 && preambleLines.length > 0) {
    blocks.push({ qNumStr: '1', lines: preambleLines });
  }

  if (blocks.length <= 1 && content.length > 200) {
    const doubleNewlineBlocks = content.split(/\n\s*\n+/);
    if (doubleNewlineBlocks.length > 2) {
      blocks.length = 0;
      doubleNewlineBlocks.forEach((blockText, idx) => {
        const trimmed = blockText.trim();
        if (trimmed) {
          blocks.push({
            qNumStr: String(idx + 1),
            lines: trimmed.split('\n'),
          });
        }
      });
    }
  }

  const devanagariMap: Record<string, string> = {
    '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
    '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
  };
  const hindiToEngOpt: Record<string, string> = {
    'क': 'A', 'ख': 'B', 'ग': 'C', 'घ': 'D',
    '1': 'A', '2': 'B', '3': 'C', '4': 'D',
  };

  blocks.forEach((block, index) => {
    const normalizedNumStr = block.qNumStr.replace(/[०-९]/g, (d) => devanagariMap[d] || d);
    const parsedNum = parseInt(normalizedNumStr, 10) || index + 1;
    const fullBlockText = block.lines.join('\n').trim();

    let questionBody = '';
    const options: { A: string; B: string; C: string; D: string; E?: string } = {
      A: '',
      B: '',
      C: '',
      D: '',
    };
    let correctAnswer: string | undefined = undefined;

    // Extract Answer key (handles ChatGPT/Gemini/DeepSeek/Claude styles)
    const ansMatch = fullBlockText.match(
      /(?:^|\n)\s*(?:\*\*|__)?(?:Correct\s*Answer|Correct\s*Option|Right\s*Answer|Ans(?:wer)?|सही\s*उत्तर|उत्तर)\s*(?:\*\*|__)?\s*[:\-\=]?\s*(?:\*\*|__)?\s*[\(\[]?([A-Ea-eक-घ1-4])[\)\]]?(?:\*\*|__)?/i
    ) || fullBlockText.match(/(?:Ans(?:wer)?|उत्तर)\s*[:\-\=]\s*[\(\[]?([A-Ea-eक-घ1-4])[\)\]]?/i);

    if (ansMatch) {
      const rawAns = ansMatch[1].toUpperCase();
      correctAnswer = hindiToEngOpt[rawAns] || rawAns;
    }

    // Strip Answer, Explanation, Solution, Hint sections cleanly from block end
    let textWithoutAns = fullBlockText
      .replace(
        /(?:^|\n)\s*(?:\*\*|__)?(?:Correct\s*Answer|Correct\s*Option|Right\s*Answer|Ans(?:wer)?|सही\s*उत्तर|उत्तर|Explanation|Solution|Hint|Note|व्याख्या|हल)\s*(?:\*\*|__)?\s*[:\-\=][\s\S]*$/i,
        ''
      )
      .replace(/\s+(?:Ans(?:wer)?|उत्तर)\s*[:\-\=]\s*[\(\[]?[A-Ea-eक-घ1-4][\)\]]?.*$/im, '')
      .trim();

    textWithoutAns = normalizeOptionLines(textWithoutAns);

    // Mask math expressions so markers inside $...$ / \(...\) are never treated as option splits
    const mathMask = buildMathMask(textWithoutAns);

    // Detect option markers: (A), [A], A., A), allowing no space before $, \, √, ∛, (, digit
    const optionMarkerRegex =
      /(?:^|[\s\n;,])(?:\(([A-Ea-eक-घ])\)|\[([A-Ea-eक-घ])\]|([A-Ea-eक-घ])[\.\)])(?=\s+|[$\\√∛(+\-\d]|$)/g;

    interface CandidateMarker {
      markerStart: number;
      contentStart: number;
      letter: string;
    }

    const candidates: CandidateMarker[] = [];
    let m: RegExpExecArray | null;

    while ((m = optionMarkerRegex.exec(textWithoutAns)) !== null) {
      const full = m[0];
      const leadingWs = full.match(/^[\s\n;,]*/)?.[0].length ?? 0;
      const markerStart = m.index + leadingWs;

      // Skip if inside math expression
      if (mathMask[markerStart]) continue;

      const rawLetter = (m[1] || m[2] || m[3]).toUpperCase();
      const letter = hindiToEngOpt[rawLetter] || rawLetter;

      // Guard abbreviations like A.M. or B.Sc. when matched via "A."
      if (m[3] && textWithoutAns[markerStart + 1] === '.') {
        const afterDot = textWithoutAns.slice(markerStart + 2);
        if (/^[A-Za-z]{1,4}\./.test(afterDot)) continue;
      }

      let contentStart = m.index + full.length;
      while (contentStart < textWithoutAns.length && /[ \t]/.test(textWithoutAns[contentStart])) {
        contentStart++;
      }

      candidates.push({ markerStart, contentStart, letter });
    }

    // Prefer an ordered A -> B -> C -> D (optional E) chain so stray "(a)" in stems is ignored.
    // When multiple 'A' candidates exist, prefer the tightest valid chain (latest 'A' before 'B')
    // and prefer markers at line starts.
    let selected: CandidateMarker[] = [];
    let bestScore = -1;
    const expectedOrder = ['A', 'B', 'C', 'D', 'E'];

    for (let startIdx = 0; startIdx < candidates.length; startIdx++) {
      if (candidates[startIdx].letter !== 'A') continue;
      const chain: CandidateMarker[] = [candidates[startIdx]];
      let nextExpected = 1;
      for (let j = startIdx + 1; j < candidates.length && nextExpected < expectedOrder.length; j++) {
        if (candidates[j].letter === expectedOrder[nextExpected]) {
          chain.push(candidates[j]);
          nextExpected++;
        }
      }

      const lineStartCount = chain.filter((c) => c.markerStart === 0 || textWithoutAns[c.markerStart - 1] === '\n').length;
      const span = chain[chain.length - 1].markerStart - chain[0].markerStart;
      // Higher chain length wins, then more line-start markers, then smaller span (latest A before B)
      const score = chain.length * 100000 + lineStartCount * 1000 - span * 0.01;
      if (score > bestScore) {
        bestScore = score;
        selected = chain;
      }
    }

    if (selected.length < 2 && candidates.length >= 2) {
      selected = candidates;
    }

    if (selected.length >= 2) {
      questionBody = stripMarkdownOutsideMath(textWithoutAns.substring(0, selected[0].markerStart));

      for (let k = 0; k < selected.length; k++) {
        const current = selected[k];
        const next = selected[k + 1];
        const optEnd = next ? next.markerStart : textWithoutAns.length;
        const optText = stripMarkdownOutsideMath(textWithoutAns.substring(current.contentStart, optEnd));

        if (current.letter === 'A') options.A = optText;
        else if (current.letter === 'B') options.B = optText;
        else if (current.letter === 'C') options.C = optText;
        else if (current.letter === 'D') options.D = optText;
        else if (current.letter === 'E') options.E = optText;
      }
    } else {
      const nonBlankLines = textWithoutAns
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (nonBlankLines.length >= 5) {
        questionBody = stripMarkdownOutsideMath(nonBlankLines[0]);
        const optKeys: ('A' | 'B' | 'C' | 'D')[] = ['A', 'B', 'C', 'D'];
        for (let idx = 0; idx < 4; idx++) {
          const l = nonBlankLines[idx + 1] || '';
          options[optKeys[idx]] = stripMarkdownOutsideMath(
            l.replace(/^[\(\[]?[A-Da-d1-4क-घ][\)\]\.\:\-]?\s*/, '')
          );
        }
      } else {
        questionBody = stripMarkdownOutsideMath(textWithoutAns);
      }
    }

    const missing: string[] = [];
    if (!options.A) missing.push('A');
    if (!options.B) missing.push('B');
    if (!options.C) missing.push('C');
    if (!options.D) missing.push('D');

    if (missing.length > 0) {
      warnings.push({
        questionNumber: parsedNum,
        severity: missing.length === 4 ? 'error' : 'warning',
        message:
          missing.length === 4
            ? `Question ${parsedNum}: Options A, B, C, D were not clearly detected.`
            : `Question ${parsedNum}: Missing option(s): ${missing.join(', ')}.`,
        rawSnippet: fullBlockText.slice(0, 120),
      });
    }

    questions.push({
      id: `q-${parsedNum}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      number: parsedNum,
      text: questionBody || `Question ${parsedNum}`,
      options,
      correctAnswer,
      rawBlock: fullBlockText,
    });
  });

  return {
    questions,
    warnings,
    totalParsed: questions.length,
    success: questions.length > 0,
  };
}
