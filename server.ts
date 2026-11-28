import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

interface GenerateQuestionsBody {
  prompt?: string;
  sourceText?: string;
  count?: number;
  language?: 'english' | 'hindi' | 'bilingual';
  difficulty?: 'easy' | 'medium' | 'hard';
  subject?: string;
  includeAnswers?: boolean;
  useLatex?: boolean;
}

interface GeneratedMCQ {
  number: number;
  question: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: string;
}

interface GeminiMCQPayload {
  subject?: string;
  lesson?: string;
  testTitle?: string;
  questions?: GeneratedMCQ[];
}

function formatQuestionsAsTxt(questions: GeneratedMCQ[], includeAnswers: boolean): string {
  return questions
    .map((q, idx) => {
      const num = idx + 1;
      const ans = (q.correctAnswer || 'A').trim().toUpperCase().replace(/[^A-D]/g, '') || 'A';
      const lines = [
        `${num}. ${String(q.question || '').trim()}`,
        `(A) ${String(q.optionA || '').trim()}`,
        `(B) ${String(q.optionB || '').trim()}`,
        `(C) ${String(q.optionC || '').trim()}`,
        `(D) ${String(q.optionD || '').trim()}`,
      ];
      if (includeAnswers) {
        lines.push(`Ans: ${ans}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, hasApiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.post('/api/gemini/generate-questions', async (req: Request, res: Response) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({
          error:
            'GEMINI_API_KEY is not configured. Please add GEMINI_API_KEY in AI Studio Settings > Secrets.',
        });
      }

      const body = (req.body || {}) as GenerateQuestionsBody;
      const prompt = String(body.prompt || '').trim();
      const sourceText = String(body.sourceText || '').trim();

      if (!prompt && !sourceText) {
        return res.status(400).json({
          error: 'Please enter a prompt or paste source text to generate/extract MCQs.',
        });
      }

      const count = Math.min(100, Math.max(1, Number(body.count) || 25));
      const language = body.language || 'bilingual';
      const difficulty = body.difficulty || 'medium';
      const subjectHint = String(body.subject || '').trim();
      const includeAnswers = body.includeAnswers !== false;
      const useLatex = body.useLatex !== false;

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const languageInstruction =
        language === 'hindi'
          ? 'Write all questions and options in clean Unicode Hindi (Devanagari script).'
          : language === 'english'
          ? 'Write all questions and options in clear English.'
          : 'Follow the language requested in the prompt; if unspecified, use clear English or Hindi/Bilingual as appropriate for Indian coaching/board exams (Bihar Board / CBSE / SSC).';

      const latexInstruction = useLatex
        ? 'For ANY mathematical, physics, or chemistry expressions (fractions, square roots, cube roots, trigonometric expressions, exponents, subscripts), ALWAYS wrap formulas in $...$ using valid LaTeX such as $\\frac{\\sin\\theta + \\cos\\theta}{1 - \\tan\\theta}$, $\\sqrt{x^2 + a^2}$, $\\sqrt[3]{27x^3 + 8}$. Never break a single formula across newlines.'
        : 'Format mathematical symbols cleanly using readable Unicode symbols.';

      const systemInstruction = [
        'You are an expert Indian exam paper setter for English Study Centre (Akashi Sasaram).',
        `Generate or extract exactly ${count} high-quality Multiple Choice Questions (MCQs) with 4 distinct options (A, B, C, D) and a verified correctAnswer ("A", "B", "C", or "D").`,
        languageInstruction,
        latexInstruction,
        `Target difficulty: ${difficulty}.`,
        'If source text/notes are provided, extract/create MCQs strictly based on the user prompt and the source text.',
        'Do NOT include option labels like "(A)" or "A." inside optionA/optionB/optionC/optionD strings, and do NOT include the question number inside the question string.',
      ].join(' ');

      const userContents = [
        subjectHint ? `Subject Hint: ${subjectHint}` : '',
        prompt ? `Teacher Prompt: ${prompt}` : `Generate ${count} MCQs from the provided text.`,
        sourceText ? `\nSource Text / Notes to extract from:\n"""\n${sourceText}\n"""` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userContents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              subject: {
                type: Type.STRING,
                description: 'Short subject name, e.g. MATHEMATICS, ENGLISH, SCIENCE',
              },
              lesson: {
                type: Type.STRING,
                description: 'Short chapter or topic name',
              },
              testTitle: {
                type: Type.STRING,
                description: 'Short test title, e.g. WEEKLY OBJECTIVE TEST',
              },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    number: { type: Type.INTEGER },
                    question: { type: Type.STRING },
                    optionA: { type: Type.STRING },
                    optionB: { type: Type.STRING },
                    optionC: { type: Type.STRING },
                    optionD: { type: Type.STRING },
                    correctAnswer: {
                      type: Type.STRING,
                      description: 'Single uppercase letter: A, B, C, or D',
                    },
                  },
                  required: ['question', 'optionA', 'optionB', 'optionC', 'optionD', 'correctAnswer'],
                },
              },
            },
            required: ['questions'],
          },
        },
      });

      const rawJson = (response.text ?? '{}').trim();
      let parsed: GeminiMCQPayload;
      try {
        parsed = JSON.parse(rawJson) as GeminiMCQPayload;
      } catch {
        return res.status(502).json({
          error: 'AI returned malformed JSON output. Please try again.',
        });
      }

      const generatedList = Array.isArray(parsed.questions) ? parsed.questions : [];
      if (generatedList.length === 0) {
        return res.status(502).json({
          error: 'No questions could be generated from this prompt. Please refine your prompt.',
        });
      }

      const normalized: GeneratedMCQ[] = generatedList.map((item, idx) => ({
        number: idx + 1,
        question: String(item.question || '').replace(/^\s*(?:Q\.?\s*)?\d+\s*[\.\)\:\-]\s*/i, '').trim(),
        optionA: String(item.optionA || '').replace(/^\s*[\(\[]?[A-Da-d][\)\.\]]\s*/i, '').trim(),
        optionB: String(item.optionB || '').replace(/^\s*[\(\[]?[A-Da-d][\)\.\]]\s*/i, '').trim(),
        optionC: String(item.optionC || '').replace(/^\s*[\(\[]?[A-Da-d][\)\.\]]\s*/i, '').trim(),
        optionD: String(item.optionD || '').replace(/^\s*[\(\[]?[A-Da-d][\)\.\]]\s*/i, '').trim(),
        correctAnswer: String(item.correctAnswer || 'A').trim().toUpperCase().slice(0, 1) || 'A',
      }));

      const txtContent = formatQuestionsAsTxt(normalized, includeAnswers);

      return res.json({
        txtContent,
        questions: normalized,
        meta: {
          subject: parsed.subject || subjectHint || 'GENERAL',
          lesson: parsed.lesson || prompt.slice(0, 50),
          testTitle: parsed.testTitle || 'AI GENERATED OBJECTIVE TEST',
        },
      });
    } catch (err: unknown) {
      console.error('Gemini question generation error:', err);
      const message = err instanceof Error ? err.message : String(err);
      const lower = message.toLowerCase();
      if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
        return res.status(403).json({
          error:
            'Gemini API key is invalid or unauthorized. Please check GEMINI_API_KEY in AI Studio Settings > Secrets.',
        });
      }
      if (lower.includes('resource_exhausted') || lower.includes('429')) {
        return res.status(429).json({
          error: 'Gemini API rate limit reached. Please wait a few seconds and try again.',
        });
      }
      return res.status(500).json({
        error: message || 'Failed to generate questions via Gemini API.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`ESC Server running at http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
