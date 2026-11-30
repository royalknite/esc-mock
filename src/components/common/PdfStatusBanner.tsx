import React, { useState } from 'react';
import { CheckCircle2, Download, Share2, AlertCircle, X } from 'lucide-react';
import {
  GeneratedPDFResult,
  triggerDirectPdfDownload,
  shareGeneratedPdf,
} from '../../utils/pdfGenerator';

interface PdfStatusBannerProps {
  readyPdf: GeneratedPDFResult | null;
  errorMsg: string | null;
  onDismissReady: () => void;
  onDismissError: () => void;
}

export const PdfStatusBanner: React.FC<PdfStatusBannerProps> = ({
  readyPdf,
  errorMsg,
  onDismissReady,
  onDismissError,
}) => {
  const [shareBusy, setShareBusy] = useState(false);

  if (!readyPdf && !errorMsg) return null;

  const handleSaveAgain = async () => {
    if (!readyPdf) return;
    await triggerDirectPdfDownload(readyPdf.blob, readyPdf.fileName);
  };

  const handleShare = async () => {
    if (!readyPdf || shareBusy) return;
    setShareBusy(true);
    try {
      const shared = await shareGeneratedPdf(readyPdf.blob, readyPdf.fileName);
      if (!shared) {
        await triggerDirectPdfDownload(readyPdf.blob, readyPdf.fileName);
      }
    } catch {
      // Fallback to direct save if user cancelled share or browser blocked Web Share
      await triggerDirectPdfDownload(readyPdf.blob, readyPdf.fileName);
    } finally {
      setShareBusy(false);
    }
  };

  return (
    <div className="space-y-2 no-print">
      {errorMsg && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-900 text-xs flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">PDF / Print Error</div>
              <div className="mt-0.5">{errorMsg}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="p-1 rounded hover:bg-red-100 text-red-700 cursor-pointer shrink-0"
            aria-label="Close error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {readyPdf && (
        <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl text-emerald-950 text-xs flex flex-wrap items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <div className="min-w-0">
              <div className="font-bold truncate">
                PDF Ready: {readyPdf.fileName}
              </div>
              <div className="text-[11px] text-emerald-800">
                {readyPdf.savedLocation
                  ? `Saved: ${readyPdf.savedLocation}`
                  : 'Download started — if not saved automatically, tap Save or Share below:'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSaveAgain}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs cursor-pointer transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save PDF</span>
            </button>
            <button
              type="button"
              onClick={handleShare}
              disabled={shareBusy}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold text-xs cursor-pointer transition-colors"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share / Open</span>
            </button>
            <button
              type="button"
              onClick={onDismissReady}
              className="p-1 rounded hover:bg-emerald-100 text-emerald-700 cursor-pointer"
              aria-label="Close banner"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
