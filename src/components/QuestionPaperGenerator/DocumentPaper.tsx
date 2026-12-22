import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileText, Upload, Download, Printer, Minus, Plus, RotateCcw } from 'lucide-react';
import {
  generateA4PDFFromElements,
  GeneratedPDFResult,
  PDFGenerationProgress,
  printElementContainer,
  isNativeCapacitorApp,
} from '../../utils/pdfGenerator';
import { HindiTextInput } from '../common/HindiTextInput';
import { MathText } from '../../utils/mathRenderer';
import { PdfStatusBanner } from '../common/PdfStatusBanner';

export const MAX_CHARS_PER_PAGE = 2200; // Includes spaces & line breaks (\n)
const A4_WIDTH = 794;
const A4_HEIGHT = 1123;
const PAGE_PAD_X = 48;
const PAGE_PAD_Y = 38;
const BODY_WIDTH = A4_WIDTH - PAGE_PAD_X * 2; // 698px
const DEFAULT_PAGE1_MAX_BODY_H = 925;
const DEFAULT_NEXT_MAX_BODY_H = 1005;
const DEFAULT_TEXT_SIZE_LEVEL = 22; // ~13.5px (3.6mm) — matches original default
const PX_PER_MM = 96 / 25.4;

const STORAGE_KEY_DOC_SETTINGS = 'esc_doc_paper_settings_v1';

interface TextSizeMetrics {
  level: number;
  fontSizePx: number;
  fontSizeMm: number;
  lineHeight: number;
  blockGapPx: number;
  blankHeightPx: number;
  subLineGapPx: number;
}

function getTextSizeMetrics(level: number): TextSizeMetrics {
  const clamped = Math.min(100, Math.max(1, Math.round(level) || DEFAULT_TEXT_SIZE_LEVEL));
  // Maps 1–100 smoothly to 9px–30px (2.4mm–7.9mm) so level 22 ≈ 13.5px default and higher values fill A4 pages cleanly
  const fontSizePx = Number((9 + ((clamped - 1) / 99) * 21).toFixed(2));
  const fontSizeMm = Number((fontSizePx / PX_PER_MM).toFixed(1));
  const lineHeight = 1.52;
  const blockGapPx = Math.max(4, Math.round(fontSizePx * 0.44));
  const blankHeightPx = Math.max(6, Math.round(fontSizePx * 0.6));
  const subLineGapPx = Math.max(2, Math.round(fontSizePx * 0.22));
  return {
    level: clamped,
    fontSizePx,
    fontSizeMm,
    lineHeight,
    blockGapPx,
    blankHeightPx,
    subLineGapPx,
  };
}

interface SavedDocSettings {
  className?: string;
  session?: string;
  textSize?: number;
}

function loadSavedDocSettings(): SavedDocSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DOC_SETTINGS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export interface DocBlock {
  id: string;
  text: string;
  chars: number; // Exact characters including spaces & \n line breaks inside block
  isBlank: boolean;
}

export interface DocPage {
  blocks: DocBlock[];
  charCount: number;
}

/**
 * Splits a single oversized line (> maxChars) cleanly on sentence/word boundaries
 * without breaking $...$, $$...$$, \(...\), or \[...\] math expressions.
 */
function splitOversizedLine(line: string, maxChars: number): string[] {
  if (line.length <= maxChars) return [line];

  // Tokenize preserving whitespace and explicit math spans
  const parts: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '$' && line[i + 1] === '$') {
      const close = line.indexOf('$$', i + 2);
      if (close !== -1) {
        parts.push(line.slice(i, close + 2));
        i = close + 2;
        continue;
      }
    }
    if (line[i] === '$') {
      let j = i + 1;
      let close = -1;
      while (j < line.length && line[j] !== '\n') {
        if (line[j] === '\\' && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (line[j] === '$') {
          close = j;
          break;
        }
        j++;
      }
      if (close > i + 1) {
        parts.push(line.slice(i, close + 1));
        i = close + 1;
        continue;
      }
    }
    if (line[i] === '\\' && (line[i + 1] === '(' || line[i + 1] === '[')) {
      const closeTok = line[i + 1] === '(' ? '\\)' : '\\]';
      const close = line.indexOf(closeTok, i + 2);
      if (close !== -1) {
        parts.push(line.slice(i, close + 2));
        i = close + 2;
        continue;
      }
    }

    if (/\s/.test(line[i])) {
      let end = i + 1;
      while (end < line.length && /\s/.test(line[end])) end++;
      parts.push(line.slice(i, end));
      i = end;
      continue;
    }

    let end = i + 1;
    while (
      end < line.length &&
      !/\s/.test(line[end]) &&
      line[end] !== '$' &&
      !(line[end] === '\\' && (line[end + 1] === '(' || line[end + 1] === '['))
    ) {
      end++;
    }
    parts.push(line.slice(i, end));
    i = end;
  }

  const chunks: string[] = [];
  let current = '';
  for (const tok of parts) {
    if (current.length > 0 && current.length + tok.length > maxChars) {
      chunks.push(current.trimEnd());
      current = tok.trimStart();
    } else {
      current += tok;
    }
  }
  if (current.trim()) chunks.push(current.trimEnd());
  return chunks.length > 0 ? chunks : [line];
}

const QUESTION_HEAD_RE =
  /^\s*(?:प्रश्न\s*[0-9०-९]+\s*[:.)\-–—]?|Q(?:uestion)?\.?\s*(?:No\.?\s*)?\d+\s*[:.)\-–—]?|\d{1,4}\s*[:.)])\s*/i;

/**
 * Parses TXT into question/paragraph blocks while preserving all spaces & line breaks.
 * Groups a question header line with its immediate sub-item lines ((i), (ii), (a), etc.)
 * as one cohesive block whenever <= MAX_CHARS_PER_PAGE so questions never split awkwardly.
 */
export function buildDocBlocks(rawText: string): DocBlock[] {
  const clean = rawText.replace(/\uFEFF/g, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!clean.trim()) return [];

  const rawLines = clean.split('\n');
  const groupedStrings: { text: string; isBlank: boolean }[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line.trim()) {
      groupedStrings.push({ text: '', isBlank: true });
      continue;
    }

    // If this line starts a question (e.g. "प्रश्न 3: ...") and subsequent lines are sub-items "(i)...", "(ii)...",
    // keep them grouped together if total length stays reasonable (<= 900 chars)
    if (QUESTION_HEAD_RE.test(line)) {
      let combined = line;
      let j = i + 1;
      while (j < rawLines.length) {
        const nextLine = rawLines[j];
        if (!nextLine.trim()) break;
        if (QUESTION_HEAD_RE.test(nextLine)) break;
        if (combined.length + 1 + nextLine.length > 900) break;
        combined += '\n' + nextLine;
        j++;
      }
      i = j - 1;
      groupedStrings.push({ text: combined, isBlank: false });
      continue;
    }

    groupedStrings.push({ text: line, isBlank: false });
  }

  const blocks: DocBlock[] = [];
  let idx = 0;
  for (const item of groupedStrings) {
    if (item.isBlank) {
      blocks.push({ id: `b-${idx++}`, text: '', chars: 1, isBlank: true });
      continue;
    }
    if (item.text.length > MAX_CHARS_PER_PAGE) {
      const splitParts = splitOversizedLine(item.text, MAX_CHARS_PER_PAGE);
      for (const part of splitParts) {
        blocks.push({ id: `b-${idx++}`, text: part, chars: part.length, isBlank: false });
      }
    } else {
      blocks.push({ id: `b-${idx++}`, text: item.text, chars: item.text.length, isBlank: false });
    }
  }

  return blocks;
}

/**
 * Paginates blocks strictly at MAX_CHARS_PER_PAGE (2200 characters including spaces & \n line breaks)
 * AND enforces real measured A4 pixel height so zero text or equations ever clip.
 */
export function paginateDocBlocks(
  blocks: DocBlock[],
  heightsById?: Map<string, number>,
  page1MaxBodyH = DEFAULT_PAGE1_MAX_BODY_H,
  nextMaxBodyH = DEFAULT_NEXT_MAX_BODY_H,
  metrics?: TextSizeMetrics
): DocPage[] {
  if (blocks.length === 0) {
    return [{ blocks: [], charCount: 0 }];
  }

  const lineH = metrics ? metrics.fontSizePx * metrics.lineHeight : 21.5;
  const blankH = metrics ? metrics.blankHeightPx : 8;
  const blockGap = metrics ? metrics.blockGapPx : 6;
  const charsPerLine = metrics ? Math.max(28, Math.round(86 * (13.5 / metrics.fontSizePx))) : 86;

  const pages: DocPage[] = [];
  let currentBlocks: DocBlock[] = [];
  let currentChars = 0;
  let currentHeight = 0;

  const pushPage = () => {
    while (currentBlocks.length > 0 && currentBlocks[currentBlocks.length - 1].isBlank) {
      currentBlocks.pop();
    }
    if (currentBlocks.length > 0) {
      const exactChars = currentBlocks.reduce(
        (sum, b, idx) => sum + (b.isBlank ? 0 : b.text.length) + (idx > 0 ? 1 : 0),
        0
      );
      pages.push({ blocks: currentBlocks, charCount: exactChars });
    }
    currentBlocks = [];
    currentChars = 0;
    currentHeight = 0;
  };

  for (const block of blocks) {
    if (currentBlocks.length === 0 && block.isBlank) continue;

    const maxBodyH = pages.length === 0 ? page1MaxBodyH : nextMaxBodyH;
    const measuredH = heightsById?.get(block.id);
    const estH =
      measuredH !== undefined
        ? measuredH
        : block.isBlank
        ? blankH
        : block.text
            .split('\n')
            .reduce((h, ln) => h + Math.max(1, Math.ceil(Math.max(1, ln.length) / charsPerLine)) * lineH, 0) +
          blockGap;

    // +1 accounts for the '\n' line break before this block when not the first block on the page
    const addedChars = (currentBlocks.length > 0 ? 1 : 0) + (block.isBlank ? 0 : block.text.length);
    const hasContent = currentBlocks.some((b) => !b.isBlank);

    const exceedsChars = hasContent && currentChars + addedChars > MAX_CHARS_PER_PAGE;
    const exceedsHeight = hasContent && currentHeight + estH > maxBodyH;

    if (exceedsChars || exceedsHeight) {
      pushPage();
      if (block.isBlank) continue;
    }

    const addedNow = (currentBlocks.length > 0 ? 1 : 0) + (block.isBlank ? 0 : block.text.length);
    currentBlocks.push(block);
    currentChars += addedNow;
    currentHeight += estH;
  }

  pushPage();
  return pages.length > 0 ? pages : [{ blocks: [], charCount: 0 }];
}

/**
 * Renders a line block with bold dark-blue question numbering ("प्रश्न 1:", "Q1.", "1.")
 * matching the English Study Centre worksheet style.
 */
function renderFormattedBlock(text: string, subLineGapPx = 3): React.ReactNode {
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const match = line.match(/^(\s*)(प्रश्न\s*[0-9०-९]+\s*[:.)\-–—]?|Q(?:uestion)?\.?\s*(?:No\.?\s*)?\d+\s*[:.)\-–—]?|\d{1,4}\s*[:.)])(\s*)(.*)$/i);
    return (
      <div
        key={i}
        style={{
          whiteSpace: 'pre-wrap',
          tabSize: 6,
          overflowWrap: 'break-word',
          marginBottom: i < lines.length - 1 ? `${subLineGapPx}px` : undefined,
        }}
      >
        {match ? (
          <>
            {match[1]}
            <strong className="font-bold text-blue-900">{match[2]}</strong>
            {match[3]}
            <MathText text={match[4]} />
          </>
        ) : (
          <MathText text={line} />
        )}
      </div>
    );
  });
}

export const DocumentPaper: React.FC = () => {
  const savedDoc = useMemo(() => loadSavedDocSettings(), []);

  const [instituteName, setInstituteName] = useState('ENGLISH STUDY CENTRE');
  const [instituteSub, setInstituteSub] = useState('AKASHI SASARAM • Mob: 7050492611');
  const [title, setTitle] = useState('SUBJECT - MATHEMATICS CLASS 10');
  const [subject, setSubject] = useState('');
  const [className, setClassName] = useState(savedDoc.className ?? '10');
  const [session, setSession] = useState(savedDoc.session ?? '2026-27');
  const [textSize, setTextSize] = useState<number>(() => {
    const v = Number(savedDoc.textSize);
    return Number.isFinite(v) && v >= 1 && v <= 100 ? Math.round(v) : DEFAULT_TEXT_SIZE_LEVEL;
  });
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<PDFGenerationProgress | null>(null);
  const [readyPdf, setReadyPdf] = useState<GeneratedPDFResult | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [fitScale, setFitScale] = useState(0.9);
  const [measuredHeights, setMeasuredHeights] = useState<Map<string, number> | undefined>(undefined);
  const [page1MaxBodyH, setPage1MaxBodyH] = useState<number>(DEFAULT_PAGE1_MAX_BODY_H);
  const [nextMaxBodyH, setNextMaxBodyH] = useState<number>(DEFAULT_NEXT_MAX_BODY_H);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const measurerRef = useRef<HTMLDivElement>(null);
  const measurerHeaderRef = useRef<HTMLElement>(null);

  const textMetrics = useMemo(() => getTextSizeMetrics(textSize), [textSize]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY_DOC_SETTINGS,
        JSON.stringify({ className, session, textSize: textMetrics.level })
      );
    } catch {
      // ignore storage errors
    }
  }, [className, session, textMetrics.level]);

  const blocks = useMemo(() => buildDocBlocks(content), [content]);
  const normalizedLen = useMemo(
    () => content.replace(/\uFEFF/g, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').length,
    [content]
  );

  const pages = useMemo(
    () => paginateDocBlocks(blocks, measuredHeights, page1MaxBodyH, nextMaxBodyH, textMetrics),
    [blocks, measuredHeights, page1MaxBodyH, nextMaxBodyH, textMetrics]
  );

  // Measure exact rendered block heights (Devanagari + KaTeX equations + line breaks + user text size)
  useLayoutEffect(() => {
    const measureEl = measurerRef.current;
    if (!measureEl) return;

    const runMeasure = () => {
      const headerH = measurerHeaderRef.current?.offsetHeight || 68;
      // Page 1 has full header + bottom margin (~14px) + footer (~34px); Page 2+ has clean top + footer (~34px)
      const p1Max = Math.max(720, A4_HEIGHT - PAGE_PAD_Y * 2 - headerH - 50);
      const pNMax = Math.max(820, A4_HEIGHT - PAGE_PAD_Y * 2 - 42);

      const nextMap = new Map<string, number>();
      measureEl.querySelectorAll<HTMLElement>('[data-doc-block-id]').forEach((el) => {
        const id = el.getAttribute('data-doc-block-id');
        if (id) {
          const isBlank = el.getAttribute('data-doc-blank') === 'true';
          nextMap.set(
            id,
            Math.ceil(el.getBoundingClientRect().height) + (isBlank ? 0 : textMetrics.blockGapPx)
          );
        }
      });

      setPage1MaxBodyH(p1Max);
      setNextMaxBodyH(pNMax);
      setMeasuredHeights(nextMap);
    };

    runMeasure();

    let cancelled = false;
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) runMeasure();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [blocks, instituteName, instituteSub, title, subject, className, session, textMetrics]);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const updateScale = () => {
      const w = el.clientWidth;
      if (!w) return;
      const horizontalPad = window.innerWidth < 640 ? 16 : 40;
      const next = Math.min(0.95, Math.max(0.28, (w - horizontalPad) / A4_WIDTH));
      setFitScale(Number(next.toFixed(3)));
    };
    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    window.addEventListener('resize', updateScale);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateScale);
    };
  }, []);

  const readFile = (file?: File) => {
    if (!file) return;
    if (!/\.(txt|md|text)$/i.test(file.name) && file.type && !file.type.startsWith('text/')) {
      setPdfError('Please upload a .txt text file.');
      return;
    }
    setPdfError(null);
    const reader = new FileReader();
    reader.onload = () => {
      setContent(String(reader.result || ''));
      setFileName(file.name);
    };
    reader.onerror = () => setPdfError('TXT file could not be read.');
    reader.readAsText(file, 'UTF-8');
  };

  const download = async () => {
    if (!content.trim() || !previewRef.current) {
      setPdfError('पहले TXT फाइल अपलोड या टेक्स्ट पेस्ट करें।');
      return;
    }
    setPdfError(null);
    setReadyPdf(null);
    setBusy(true);
    try {
      const elements = Array.from(previewRef.current.querySelectorAll<HTMLElement>('.document-a4-page'));
      const safeTitle = (title || 'Question_Paper').replace(/[^\w\- ]/g, '').trim().replace(/\s+/g, '_');
      const result = await generateA4PDFFromElements(
        elements,
        `${safeTitle || 'Question_Paper'}.pdf`,
        setProgress
      );
      setReadyPdf(result);
    } catch (error) {
      console.error(error);
      setPdfError(error instanceof Error ? error.message : 'PDF नहीं बन पाया। Print विकल्प का उपयोग करें।');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const totalPreviewHeight = Math.round(
    (pages.length * A4_HEIGHT + Math.max(0, pages.length - 1) * 20) * fitScale
  );

  return (
    <div className="space-y-5 min-w-0">
      <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4 no-print">
        <div className="flex items-center gap-2">
          <FileText className="text-blue-800" />
          <div>
            <h2 className="font-black text-lg">Paper – A4 Worksheet &amp; TXT PDF Generator</h2>
            <p className="text-xs text-slate-500">
              प्रति A4 पेज अधिकतम <strong>2,200 अक्षर</strong> (Spaces और Line Breaks सहित), Heading, Footer, प्रश्न हाइलाइट और गणितीय समीकरण (LaTeX) सपोर्ट के साथ।
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="text-xs font-bold text-slate-700">
            Institute Heading
            <HindiTextInput
              value={instituteName}
              onValueChange={setInstituteName}
              className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
              placeholder="ENGLISH STUDY CENTRE"
            />
          </label>
          <label className="text-xs font-bold text-slate-700">
            Location &amp; Mobile
            <HindiTextInput
              value={instituteSub}
              onValueChange={setInstituteSub}
              className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
              placeholder="AKASHI SASARAM • Mob: 7050492611"
            />
          </label>
          <label className="text-xs font-bold text-slate-700">
            Subject / Title (Right Top)
            <HindiTextInput
              value={title}
              onValueChange={setTitle}
              className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
              placeholder="SUBJECT - MATHEMATICS CLASS 10"
            />
          </label>
          <label className="text-xs font-bold text-slate-700">
            Chapter / Lesson (Right Subheading)
            <HindiTextInput
              value={subject}
              onValueChange={setSubject}
              className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
              placeholder="अध्याय 4 : द्विघात समीकरण (Quadratic Equations)"
            />
          </label>
          <label className="text-xs font-bold text-slate-700">
            Class
            <HindiTextInput
              value={className}
              onValueChange={setClassName}
              className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
              placeholder="e.g. 10 / 12"
            />
          </label>
          <label className="text-xs font-bold text-slate-700">
            Session
            <HindiTextInput
              value={session}
              onValueChange={setSession}
              className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
              placeholder="e.g. 2026-27"
            />
          </label>
        </div>

        {/* Text Size Adjust Control (1–100) */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-xs font-bold text-slate-800 block">
                Text Size Adjust (1–100)
              </span>
              <span className="text-[11px] text-slate-500 font-hindi">
                पेज में जगह बचने पर टेक्स्ट छोटा या बड़ा करें
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-blue-900 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-lg tabular-nums">
                {textMetrics.level} • {textMetrics.fontSizePx.toFixed(1)}px ({textMetrics.fontSizeMm.toFixed(1)}mm)
              </span>
              {textMetrics.level !== DEFAULT_TEXT_SIZE_LEVEL && (
                <button
                  type="button"
                  onClick={() => setTextSize(DEFAULT_TEXT_SIZE_LEVEL)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-slate-900 bg-white border border-slate-300 rounded-lg px-2 py-1 cursor-pointer"
                  title="Reset to default size"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTextSize((prev) => Math.max(1, prev - 2))}
              className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0 cursor-pointer"
              aria-label="Decrease text size"
            >
              <Minus className="w-4 h-4" />
            </button>
            <input
              type="range"
              min={1}
              max={100}
              step={1}
              value={textMetrics.level}
              onChange={(e) => setTextSize(Number(e.target.value))}
              className="flex-1 accent-blue-900 cursor-pointer h-2"
              aria-label="Text size scale from 1 to 100"
            />
            <button
              type="button"
              onClick={() => setTextSize((prev) => Math.min(100, prev + 2))}
              className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0 cursor-pointer"
              aria-label="Increase text size"
            >
              <Plus className="w-4 h-4" />
            </button>
            <input
              type="number"
              min={1}
              max={100}
              value={textSize}
              onChange={(e) => {
                const raw = parseInt(e.target.value, 10);
                if (Number.isNaN(raw)) {
                  setTextSize(1);
                } else {
                  setTextSize(Math.min(100, Math.max(1, raw)));
                }
              }}
              className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-xs font-bold tabular-nums shrink-0"
              aria-label="Exact text size value 1 to 100"
            />
          </div>
        </div>

        <label className="flex items-center justify-center gap-2 border-2 border-dashed border-blue-300 bg-blue-50 rounded-xl p-5 cursor-pointer text-blue-900 font-bold text-sm">
          <Upload className="w-5 h-5" /> {fileName || 'TXT फाइल चुनें (.txt)'}
          <input
            type="file"
            accept=".txt,.md,text/plain"
            className="hidden"
            onChange={(e) => readFile(e.target.files?.[0])}
          />
        </label>

        <label className="block text-xs font-bold text-slate-700">
          या TXT का content यहाँ paste करें
          <textarea
            rows={7}
            value={content}
            dir="auto"
            lang="hi"
            onChange={(e) => setContent(e.target.value)}
            className="mt-1 w-full rounded-lg border p-3 text-sm font-normal font-hindi"
            placeholder="प्रश्न 1: ...&#10;प्रश्न 2: ...&#10;(i) 2x² - 3x + 5 = 0"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600">
            Total: <strong>{normalizedLen} chars</strong> (with spaces &amp; line breaks) • <strong>{pages.length} A4 page(s)</strong> (Max {MAX_CHARS_PER_PAGE} chars/page)
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setPdfError(null);
                if (isNativeCapacitorApp()) {
                  if (!busy) download();
                } else {
                  printElementContainer('document-paper-preview');
                }
              }}
              disabled={!content.trim()}
              className="rounded-lg bg-slate-100 hover:bg-slate-200 px-3 py-2 text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              <Printer className="inline w-4 h-4 mr-1" />
              Print
            </button>
            <button
              onClick={download}
              disabled={!content.trim() || busy}
              className="rounded-lg bg-blue-900 hover:bg-blue-950 text-white px-4 py-2 text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              <Download className="inline w-4 h-4 mr-1" />
              {busy ? 'PDF बन रहा है...' : 'Download PDF'}
            </button>
          </div>
        </div>
        {progress && <p className="text-xs text-blue-800 font-semibold">{progress.status}</p>}
      </section>

      <PdfStatusBanner
        readyPdf={readyPdf}
        errorMsg={pdfError}
        onDismissReady={() => setReadyPdf(null)}
        onDismissError={() => setPdfError(null)}
      />

      {/* Hidden exact-width A4 measurer (matches Page 1 header + dynamic body size + KaTeX equations) */}
      <div
        aria-hidden="true"
        className="no-print"
        style={{
          position: 'fixed',
          left: '-99999px',
          top: 0,
          width: `${BODY_WIDTH}px`,
          visibility: 'hidden',
          pointerEvents: 'none',
          zIndex: -1,
        }}
      >
        <header
          ref={measurerHeaderRef}
          className="flex items-start justify-between gap-4 border-b-2 border-blue-900 pb-2.5 mb-3.5 font-hindi"
        >
          <div className="min-w-0">
            <h1 className="text-[22px] font-black text-blue-950 uppercase tracking-tight leading-none">
              {instituteName || 'ENGLISH STUDY CENTRE'}
            </h1>
            {instituteSub && (
              <p className="text-[11px] font-semibold text-slate-600 mt-1">{instituteSub}</p>
            )}
          </div>
          <div className="text-right min-w-0">
            <div className="text-[13px] font-extrabold text-slate-900 uppercase leading-tight">
              {title || 'QUESTION PAPER'}
            </div>
            {subject && (
              <div className="text-[12px] font-bold text-blue-800 mt-0.5 font-hindi" lang="hi" dir="auto">
                {subject}
              </div>
            )}
            {(className.trim() || session.trim()) && (
              <div className="text-[11px] font-bold text-slate-700 mt-0.5 font-hindi" lang="hi" dir="auto">
                {className.trim() && <span>Class: {className.trim()}</span>}
                {className.trim() && session.trim() && <span className="mx-1.5 text-slate-400">•</span>}
                {session.trim() && <span>Session: {session.trim()}</span>}
              </div>
            )}
          </div>
        </header>

        <div
          ref={measurerRef}
          className="text-slate-900 font-hindi"
          lang="hi"
          dir="auto"
          style={{
            width: `${BODY_WIDTH}px`,
            fontSize: `${textMetrics.fontSizePx}px`,
            lineHeight: textMetrics.lineHeight,
            overflowWrap: 'break-word',
            wordBreak: 'normal',
          }}
        >
          {blocks.map((b) => (
            <div
              key={b.id}
              data-doc-block-id={b.id}
              data-doc-blank={b.isBlank ? 'true' : 'false'}
              style={{
                minHeight: b.isBlank ? `${textMetrics.blankHeightPx}px` : undefined,
                marginBottom: b.isBlank ? 0 : `${textMetrics.blockGapPx}px`,
              }}
            >
              {b.isBlank ? '\u00A0' : renderFormattedBlock(b.text, textMetrics.subLineGapPx)}
            </div>
          ))}
        </div>
      </div>

      {/* Live Multi-Page A4 Preview matching the Worksheet Reference */}
      <div
        ref={wrapperRef}
        className="preview-wrapper w-full overflow-x-auto rounded-2xl bg-slate-200 p-2 sm:p-5 flex justify-center"
      >
        <div
          className="preview-scale-box mx-auto shrink-0"
          style={{
            width: `${Math.round(A4_WIDTH * fitScale)}px`,
            height: `${totalPreviewHeight}px`,
          }}
        >
          <div
            id="document-paper-preview"
            ref={previewRef}
            className="space-y-5"
            style={{
              width: `${A4_WIDTH}px`,
              transform: `scale(${fitScale})`,
              transformOrigin: 'top left',
            }}
          >
            {pages.map((page, index) => (
              <article
                key={index}
                className="document-a4-page a4-sheet bg-white shadow-xl border border-slate-300 font-hindi flex flex-col justify-between"
                style={{
                  width: A4_WIDTH,
                  height: A4_HEIGHT,
                  minHeight: A4_HEIGHT,
                  maxHeight: A4_HEIGHT,
                  padding: `${PAGE_PAD_Y}px ${PAGE_PAD_X}px`,
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                }}
              >
                <div className="flex flex-col flex-1 min-h-0">
                  {/* Top Master Header on Page 1 (clean continuation on Page 2+ matching PDF) */}
                  {index === 0 && (
                    <header className="flex items-start justify-between gap-4 border-b-2 border-blue-900 pb-2.5 mb-3.5 font-hindi shrink-0">
                      <div className="min-w-0">
                        <h1 className="text-[22px] font-black text-blue-950 uppercase tracking-tight leading-none">
                          {instituteName || 'ENGLISH STUDY CENTRE'}
                        </h1>
                        {instituteSub && (
                          <p className="text-[11px] font-semibold text-slate-600 mt-1">
                            {instituteSub}
                          </p>
                        )}
                      </div>
                      <div className="text-right min-w-0">
                        <div className="text-[13px] font-extrabold text-slate-900 uppercase leading-tight">
                          {title || 'QUESTION PAPER'}
                        </div>
                        {subject && (
                          <div className="text-[12px] font-bold text-blue-800 mt-0.5 font-hindi" lang="hi" dir="auto">
                            {subject}
                          </div>
                        )}
                        {(className.trim() || session.trim()) && (
                          <div className="text-[11px] font-bold text-slate-700 mt-0.5 font-hindi" lang="hi" dir="auto">
                            {className.trim() && <span>Class: {className.trim()}</span>}
                            {className.trim() && session.trim() && (
                              <span className="mx-1.5 text-slate-400">•</span>
                            )}
                            {session.trim() && <span>Session: {session.trim()}</span>}
                          </div>
                        )}
                      </div>
                    </header>
                  )}

                  <div
                    className="flex-1 min-h-0 text-slate-900 font-hindi"
                    lang="hi"
                    dir="auto"
                    style={{
                      fontSize: `${textMetrics.fontSizePx}px`,
                      lineHeight: textMetrics.lineHeight,
                      overflowWrap: 'break-word',
                      wordBreak: 'normal',
                    }}
                  >
                    {page.blocks.map((b) => (
                      <div
                        key={b.id}
                        style={{
                          minHeight: b.isBlank ? `${textMetrics.blankHeightPx}px` : undefined,
                          marginBottom: b.isBlank ? 0 : `${textMetrics.blockGapPx}px`,
                        }}
                      >
                        {b.isBlank ? '\u00A0' : renderFormattedBlock(b.text, textMetrics.subLineGapPx)}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Bottom Footer matching English Study Centre Worksheet PDF */}
                <footer className="border-t border-slate-300 pt-2 mt-2 flex items-center justify-between text-[10.5px] font-hindi shrink-0">
                  <div>
                    <span className="font-bold text-blue-900 uppercase">
                      {instituteName || 'ENGLISH STUDY CENTRE'}
                    </span>
                    {instituteSub && (
                      <span className="text-slate-600"> • {instituteSub}</span>
                    )}
                  </div>
                  <div className="font-semibold text-slate-800">
                    Page {index + 1} of {pages.length}
                  </div>
                </footer>
              </article>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
