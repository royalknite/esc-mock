import React, { useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  Download,
  Copy,
  Check,
  ArrowRight,
  FileText,
  Wand2,
  Eye,
  Code2,
  AlertCircle,
  Loader2,
  BookOpen,
  Paperclip,
  X,
  FileUp,
} from 'lucide-react';
import { parseMCQText } from '../../utils/txtParser';
import { MathText } from '../../utils/mathRenderer';
import { Question, ParseWarning } from '../../types';

interface AIQuestionCreatorProps {
  onLoadIntoMCQPaper: (
    questions: Question[],
    warnings: ParseWarning[],
    rawText: string,
    fileName: string,
    meta?: { subject?: string; lesson?: string; testTitle?: string }
  ) => void;
}

const PROMPT_PRESETS = [
  {
    label: 'Trigonometry & Roots (Math)',
    subject: 'MATHEMATICS',
    prompt:
      'Class 10 Trigonometry & Algebra ke 25 hard MCQ questions banao jisme square roots, cube roots aur trigonometric fractions (sin, cos, tan) ho. Hindi aur English dono me clear options ke saath.',
    language: 'bilingual' as const,
    useLatex: true,
  },
  {
    label: 'English Grammar (Tense & Voice)',
    subject: 'ENGLISH',
    prompt:
      'Create 25 Bihar Board Class 12 objective MCQ questions on Tense, Active-Passive Voice, and Prepositions with 4 tricky options.',
    language: 'english' as const,
    useLatex: false,
  },
  {
    label: 'Hindi Vyakaran (हिन्दी)',
    subject: 'HINDI',
    prompt:
      'कक्षा 10 एवं 12 के लिए संधि, समास, उपसर्ग, प्रत्यय और पर्यायवाची पर आधारित 25 महत्वपूर्ण वस्तुनिष्ठ प्रश्न (MCQ) शुद्ध हिंदी में तैयार करें।',
    language: 'hindi' as const,
    useLatex: false,
  },
  {
    label: 'Physics & Chemistry Formulas',
    subject: 'SCIENCE',
    prompt:
      'Class 10/12 Science (Physics Optics, Electricity & Chemistry) ke 25 formula-based MCQ questions LaTeX equations aur fractions ke saath banao.',
    language: 'bilingual' as const,
    useLatex: true,
  },
];

export const AIQuestionCreator: React.FC<AIQuestionCreatorProps> = ({ onLoadIntoMCQPaper }) => {
  const [prompt, setPrompt] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [showSourceBox, setShowSourceBox] = useState(false);
  const [attachedPdf, setAttachedPdf] = useState<{
    name: string;
    size: number;
    base64: string;
  } | null>(null);
  const [extractAllFromPdf, setExtractAllFromPdf] = useState(true);
  const [isPdfDragging, setIsPdfDragging] = useState(false);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const [subjectHint, setSubjectHint] = useState('');
  const [count, setCount] = useState<number>(25);
  const [language, setLanguage] = useState<'english' | 'hindi' | 'bilingual'>('bilingual');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [includeAnswers, setIncludeAnswers] = useState(true);
  const [useLatex, setUseLatex] = useState(true);

  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [generatedTxt, setGeneratedTxt] = useState('');
  const [generatedMeta, setGeneratedMeta] = useState<{
    subject?: string;
    lesson?: string;
    testTitle?: string;
  }>({});
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview');
  const [copied, setCopied] = useState(false);

  const parsedPreview = useMemo(() => parseMCQText(generatedTxt), [generatedTxt]);

  const handleAttachPdf = (file?: File) => {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setErrorMsg('कृपया केवल .PDF फाइल अटैच करें।');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setErrorMsg('PDF फाइल 15 MB से छोटी होनी चाहिए।');
      return;
    }
    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      setAttachedPdf({
        name: file.name,
        size: file.size,
        base64,
      });
      if (!prompt.trim()) {
        setPrompt('Is PDF me se sabhi MCQ questions aur options sahi format me extract karo.');
      }
    };
    reader.onerror = () => setErrorMsg('PDF फाइल पढ़ी नहीं जा सकी।');
    reader.readAsDataURL(file);
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() && !sourceText.trim() && !attachedPdf) {
      setErrorMsg('कृपया Prompt लिखें, Source Text पेस्ट करें, या PDF फाइल अटैच करें।');
      return;
    }

    setErrorMsg(null);
    setIsGenerating(true);

    try {
      const response = await fetch('/api/gemini/generate-questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          sourceText: sourceText.trim(),
          pdfBase64: attachedPdf?.base64,
          pdfName: attachedPdf?.name,
          extractAllFromPdf: Boolean(attachedPdf && extractAllFromPdf),
          count,
          language,
          difficulty,
          subject: subjectHint.trim(),
          includeAnswers,
          useLatex,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `Request failed (${response.status})`);
      }

      setGeneratedTxt(String(data.txtContent || ''));
      setGeneratedMeta(data.meta || {});
      setViewMode('preview');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate MCQs.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDownloadTxt = () => {
    if (!generatedTxt.trim()) return;
    const base = (generatedMeta.subject || subjectHint || 'ESC_AI_MCQs')
      .replace(/[^\w\-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const fileName = `${base || 'ESC_AI_MCQs'}_${parsedPreview.questions.length || count}Q.txt`;
    const blob = new Blob([generatedTxt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const handleCopyTxt = async () => {
    if (!generatedTxt.trim()) return;
    try {
      await navigator.clipboard.writeText(generatedTxt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback copy ignored if clipboard blocked
    }
  };

  const handleCreatePaper = () => {
    if (!generatedTxt.trim()) return;
    const result = parseMCQText(generatedTxt);
    if (result.questions.length === 0) {
      setErrorMsg('TXT format में कोई प्रश्न नहीं मिला। कृपया Raw TXT जांचें।');
      return;
    }
    const base = (generatedMeta.subject || subjectHint || 'AI_Generated')
      .replace(/[^\w\-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    onLoadIntoMCQPaper(
      result.questions,
      result.warnings,
      generatedTxt,
      `${base || 'AI_Generated'}_${result.questions.length}Q.txt`,
      generatedMeta
    );
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Prompt & Generator Settings */}
      <form
        onSubmit={handleGenerate}
        className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 text-white flex items-center justify-center shadow-xs">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-black text-slate-900 text-sm sm:text-base">
                AI Question &amp; TXT Creator
              </h2>
              <p className="text-xs text-slate-500">
                Prompt दें, AI अपने आप TXT बनाएगा → सीधे MCQ Paper बनाएं
              </p>
            </div>
          </div>
          <span className="text-[10px] font-extrabold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full border border-amber-200">
            GEMINI AI
          </span>
        </div>

        {/* Quick Presets */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
            Quick Topic Templates:
          </span>
          <div className="flex flex-wrap gap-1.5">
            {PROMPT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setPrompt(preset.prompt);
                  setSubjectHint(preset.subject);
                  setLanguage(preset.language);
                  setUseLatex(preset.useLatex);
                }}
                className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-900 border border-slate-200 hover:border-blue-300 transition-colors cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Attach PDF Box */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Paperclip className="w-3.5 h-3.5 text-red-600" />
              <span>Attach PDF (PDF से प्रश्न निकालें)</span>
            </span>
            <span className="text-[10px] text-slate-500 font-medium">Scanned &amp; Text PDF • Max 15 MB</span>
          </div>

          <input
            ref={pdfInputRef}
            type="file"
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => {
              handleAttachPdf(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {!attachedPdf ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsPdfDragging(true);
              }}
              onDragLeave={() => setIsPdfDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsPdfDragging(false);
                handleAttachPdf(e.dataTransfer.files?.[0]);
              }}
              onClick={() => pdfInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-3.5 text-center cursor-pointer transition-all flex items-center justify-center gap-2.5 ${
                isPdfDragging
                  ? 'border-blue-600 bg-blue-50'
                  : 'border-slate-300 hover:border-blue-500 bg-slate-50/70 hover:bg-blue-50/40'
              }`}
            >
              <FileUp className="w-5 h-5 text-blue-700 shrink-0" />
              <div className="text-left">
                <div className="text-xs font-bold text-slate-800">
                  Click or Drop PDF File to Extract Questions
                </div>
                <div className="text-[11px] text-slate-500">
                  Book pages, scanned test papers, Hindi/English &amp; Math PDFs supported
                </div>
              </div>
            </div>
          ) : (
            <div className="p-3 rounded-xl border border-emerald-300 bg-emerald-50/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-5 h-5 text-red-600 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">{attachedPdf.name}</div>
                    <div className="text-[11px] text-emerald-800 font-semibold">
                      {(attachedPdf.size / (1024 * 1024)).toFixed(2)} MB • Ready for AI Extraction
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachedPdf(null)}
                  className="p-1 rounded-lg text-slate-500 hover:text-red-600 hover:bg-white cursor-pointer"
                  title="Remove PDF"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={extractAllFromPdf}
                  onChange={(e) => setExtractAllFromPdf(e.target.checked)}
                  className="rounded border-emerald-400 text-emerald-700"
                />
                <span>PDF से सभी मौजूद MCQs एक साथ निकालें (Extract All MCQs)</span>
              </label>
            </div>
          )}
        </div>

        {/* Main Prompt */}
        <div>
          <label className="block text-xs font-bold text-slate-800 mb-1">
            आपका Prompt (Topic, Class, Formula, या PDF Extraction निर्देश लिखें):
          </label>
          <textarea
            rows={4}
            dir="auto"
            lang="hi"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="उदाहरण: Attached PDF se sabhi MCQ extract karo / Class 10 Trigonometry ke 25 MCQ banao jisme roots, cube roots aur trigonometric fractions ho..."
            className="w-full rounded-xl border border-slate-300 p-3 text-xs sm:text-sm font-hindi focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
          />
        </div>

        {/* Optional Source Passage / Notes */}
        <div>
          <button
            type="button"
            onClick={() => setShowSourceBox(!showSourceBox)}
            className="text-xs font-bold text-blue-700 hover:text-blue-900 underline cursor-pointer"
          >
            {showSourceBox
              ? '− Hide Source Text / Notes Box'
              : '+ Paste Notes / Chapter / Unformatted Text to Extract MCQs'}
          </button>

          {showSourceBox && (
            <textarea
              rows={4}
              dir="auto"
              lang="hi"
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              placeholder="यहाँ कोई भी पाठ, नोट्स या कच्चे प्रश्न पेस्ट करें — AI आपके Prompt के अनुसार उसमें से MCQ निकालकर TXT बना देगा..."
              className="mt-2 w-full rounded-xl border border-blue-200 bg-blue-50/30 p-3 text-xs font-hindi focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          )}
        </div>

        {/* Configuration Grid */}
        <div className="grid grid-cols-2 gap-3 pt-1">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Questions Count:
            </label>
            <div className="flex items-center gap-1.5">
              {[10, 25, 50].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCount(n)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer transition-colors ${
                    count === n
                      ? 'bg-blue-900 text-white border-blue-950'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {n}
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={100}
                value={count}
                onChange={(e) => setCount(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
                className="w-16 px-2 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-center"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Language:
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as 'english' | 'hindi' | 'bilingual')}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold bg-white"
            >
              <option value="bilingual">Bilingual (Eng / Hindi)</option>
              <option value="english">English Only</option>
              <option value="hindi">Hindi (हिन्दी केवल)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Difficulty Level:
            </label>
            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as 'easy' | 'medium' | 'hard')}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold bg-white"
            >
              <option value="easy">Easy (Basic)</option>
              <option value="medium">Medium (Board Exam)</option>
              <option value="hard">Hard (Competitive / Deep)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Subject (Optional):
            </label>
            <input
              type="text"
              value={subjectHint}
              onChange={(e) => setSubjectHint(e.target.value)}
              placeholder="e.g. MATHS / ENGLISH"
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-medium bg-white"
            />
          </div>
        </div>

        {/* Toggles */}
        <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-700">
          <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={useLatex}
              onChange={(e) => setUseLatex(e.target.checked)}
              className="rounded border-slate-300 text-blue-900"
            />
            <span>LaTeX Math Formulas ($...$)</span>
          </label>
          <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={includeAnswers}
              onChange={(e) => setIncludeAnswers(e.target.checked)}
              className="rounded border-slate-300 text-blue-900"
            />
            <span>Include Answer Key</span>
          </label>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{errorMsg}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={isGenerating}
          className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-blue-900 via-indigo-900 to-blue-950 hover:from-blue-800 hover:to-indigo-900 disabled:opacity-60 text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 cursor-pointer transition-all"
        >
          {isGenerating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
              <span>
                {attachedPdf ? 'AI PDF पढ़कर Questions निकाल रहा है...' : 'AI Questions बना रहा है...'}
              </span>
            </>
          ) : (
            <>
              <Wand2 className="w-4 h-4 text-amber-300" />
              <span>
                {attachedPdf ? 'Extract Questions from PDF & Create TXT' : 'Generate Questions & Create TXT'}
              </span>
            </>
          )}
        </button>
      </form>

      {/* Right: Generated TXT & Live LaTeX Preview */}
      <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <FileText className="w-5 h-5 text-blue-900" />
            <div>
              <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                Generated MCQ TXT &amp; Formula Preview
              </h3>
              <p className="text-xs text-slate-500">
                {parsedPreview.questions.length > 0
                  ? `${parsedPreview.questions.length} MCQs ready • TXT डाउनलोड करें या सीधे MCQ Paper बनाएं`
                  : 'Prompt सबमिट करने के बाद यहाँ प्रश्न और TXT दिखेगा'}
              </p>
            </div>
          </div>

          {generatedTxt && (
            <div className="flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer ${
                  viewMode === 'preview' ? 'bg-white text-blue-950 shadow-2xs' : 'text-slate-600'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Math Preview</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer ${
                  viewMode === 'raw' ? 'bg-white text-blue-950 shadow-2xs' : 'text-slate-600'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>Edit TXT</span>
              </button>
            </div>
          )}
        </div>

        {/* Action Toolbar */}
        {generatedTxt && (
          <div className="flex flex-wrap items-center gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={handleCreatePaper}
              className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-900 hover:bg-blue-950 text-white font-bold text-xs sm:text-sm shadow-sm cursor-pointer transition-colors"
            >
              <BookOpen className="w-4 h-4 text-amber-300" />
              <span>Create MCQ Question Paper</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleDownloadTxt}
              className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs cursor-pointer transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>Download .TXT</span>
            </button>

            <button
              type="button"
              onClick={handleCopyTxt}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs border border-slate-300 cursor-pointer transition-colors"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Copied!' : 'Copy TXT'}</span>
            </button>
          </div>
        )}

        {/* Content Body */}
        {!generatedTxt ? (
          <div className="rounded-xl border-2 border-dashed border-slate-200 bg-slate-50/70 py-16 px-6 text-center space-y-2">
            <Sparkles className="w-10 h-10 text-amber-500 mx-auto opacity-80" />
            <h4 className="font-bold text-slate-800 text-sm">
              Ready to Create AI Question Bank &amp; TXT File
            </h4>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              बाएँ तरफ अपना Prompt लिखें (जैसे Trigonometry with cube roots &amp; fractions, English Grammar, या Hindi Vyakaran) और Generate दबाएँ। AI द्वारा बनाया गया TXT आप डाउनलोड कर सकते हैं या 1 क्लिक में A4 MCQ Question Paper में बदल सकते हैं।
            </p>
          </div>
        ) : viewMode === 'raw' ? (
          <textarea
            rows={18}
            value={generatedTxt}
            onChange={(e) => setGeneratedTxt(e.target.value)}
            dir="auto"
            lang="hi"
            className="w-full rounded-xl border border-slate-300 p-3.5 text-xs sm:text-sm font-mono bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        ) : (
          <div className="max-h-[540px] overflow-y-auto space-y-3 pr-1">
            {parsedPreview.questions.map((q) => (
              <div
                key={q.id}
                className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2 font-hindi"
              >
                <div className="flex items-start gap-2 text-sm font-semibold text-slate-900">
                  <span className="font-black text-blue-950 shrink-0">{q.number}.</span>
                  <div className="min-w-0 flex-1">
                    <MathText text={q.text} />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-5 text-xs text-slate-800">
                  {(['A', 'B', 'C', 'D'] as const).map((opt) => (
                    <div key={opt} className="bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                      <strong className="text-blue-950">({opt})</strong>{' '}
                      <MathText text={q.options[opt]} />
                    </div>
                  ))}
                </div>
                {q.correctAnswer && (
                  <div className="pl-5 text-[11px] font-bold text-emerald-700">
                    Answer: ({q.correctAnswer})
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
