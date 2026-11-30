import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { fitQuestionColumns } from './fitPage';

export interface PDFGenerationProgress {
  currentPage: number;
  totalPages: number;
  status: string;
}

/** True inside the Android app or on a phone/tablet browser (where window.print() does not work). */
export function isMobileOrNative(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

function safeFileName(fileName: string): string {
  const cleaned = fileName.replace(/[\\/:*?"<>|]+/g, '_').trim();
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned || 'Question_Paper'}.pdf`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Unable to read generated PDF'));
    reader.readAsDataURL(blob);
  });
}

/**
 * html2canvas 1.4.x cannot parse Tailwind v4's oklch/oklab declarations in
 * some WebViews. The clone callback inlines the browser's already-resolved
 * computed styles (normally rgb/px values), then removes external stylesheets.
 * This keeps the visual layout while avoiding the color-parser failure.
 */
/**
 * Builds @font-face CSS with the fonts embedded as data: URIs (only the latin + devanagari
 * subsets of Inter / Noto Sans Devanagari). The html2canvas clone lives in an iframe that
 * would otherwise load fonts late or not at all, so its layout (line wrapping, word spaces)
 * differed from what is painted -> glued words, big gaps, cut questions.
 */
let embeddedFontCssPromise: Promise<string> | null = null;

function getEmbeddedFontCss(): Promise<string> {
  if (!embeddedFontCssPromise) {
    embeddedFontCssPromise = buildEmbeddedFontCss().catch((e) => {
      console.warn('Font embedding failed', e);
      embeddedFontCssPromise = null; // retry next time
      return '';
    });
  }
  return embeddedFontCssPromise;
}

async function buildEmbeddedFontCss(): Promise<string> {
  const wantedFamilies = /Inter|Noto Sans Devanagari|KaTeX_/;
  const wantedSubsets = new Set(['latin', 'devanagari']);
  const blocks: string[] = [];

  // 1. Collect local/same-origin @font-face rules (e.g. bundled @fontsource/noto-sans-devanagari)
  const walkLocal = (rules: CSSRuleList, baseHref: string) => {
    Array.from(rules).forEach((rule) => {
      if (typeof CSSFontFaceRule !== 'undefined' && rule instanceof CSSFontFaceRule) {
        const text = rule.cssText;
        const family = /font-family:\s*['"]?([^;'"]+)['"]?/.exec(text)?.[1] ?? '';
        if (wantedFamilies.test(family)) {
          // Prefer woff2 when multiple formats (.woff2, .woff, .ttf) are listed to cut memory/network overhead
          const compactSrc = text.replace(/src:\s*([^;]+);/i, (full, srcList: string) => {
            const woff2Match = srcList.match(/url\([^)]*\.woff2[^)]*\)(?:\s*format\([^)]*\))?/i);
            return woff2Match ? `src: ${woff2Match[0]};` : full;
          });
          const normalized = compactSrc.replace(/url\((['"]?)([^)'"]+)\1\)/g, (_m, _q, rawUrl: string) => {
            if (rawUrl.startsWith('data:')) return `url("${rawUrl}")`;
            try {
              const abs = new URL(rawUrl, baseHref).href;
              return `url("${abs}")`;
            } catch {
              return `url("${rawUrl}")`;
            }
          });
          blocks.push(normalized);
        }
      } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
        walkLocal((rule as CSSGroupingRule).cssRules, baseHref);
      }
    });
  };

  Array.from(document.styleSheets).forEach((sheet) => {
    try {
      walkLocal(sheet.cssRules, sheet.href || window.location.href);
    } catch {
      // Cross-origin Google Fonts stylesheet handled below.
    }
  });

  // 2. Also collect Google Fonts stylesheets if reachable
  const links = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href*="fonts.googleapis.com"]')
  );
  for (const link of links) {
    try {
      const css = await (await fetch(link.href)).text();
      const re = /\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]*\})/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(css)) !== null) {
        const subset = m[1];
        const block = m[2];
        const family = /font-family:\s*['"]?([^;'"]+)['"]?/.exec(block)?.[1] ?? '';
        if (wantedSubsets.has(subset) && wantedFamilies.test(family)) blocks.push(block);
      }
    } catch {
      // Ignore offline/network errors for remote Google Fonts when local fonts are present
    }
  }

  const urls = Array.from(
    new Set(
      blocks.flatMap((b) =>
        Array.from(b.matchAll(/url\((['"]?)(https?:[^)'"]+)\1\)/g)).map((x) => x[2])
      )
    )
  );
  const dataUrls = new Map<string, string>();
  await Promise.all(
    urls.map(async (u) => {
      try {
        const res = await fetch(u);
        if (!res.ok) return;
        const blob = await res.blob();
        const mime = blob.type || (u.endsWith('.woff2') ? 'font/woff2' : 'font/woff');
        dataUrls.set(u, `data:${mime};base64,${await blobToBase64(blob)}`);
      } catch {
        // Skip failed font URL
      }
    })
  );

  return blocks
    .map((b) =>
      b.replace(/url\((['"]?)(https?:[^)'"]+)\1\)/g, (_all, _q, u: string) => {
        const resolved = dataUrls.get(u);
        return resolved ? `url("${resolved}")` : `url("${u}")`;
      })
    )
    .join('\n');
}

/** Collects @font-face rules (Hindi/English fonts) from every readable stylesheet. */
function collectFontFaceCss(): string {
  const out: string[] = [];
  const walk = (rules: CSSRuleList) => {
    Array.from(rules).forEach((rule) => {
      if (typeof CSSFontFaceRule !== 'undefined' && rule instanceof CSSFontFaceRule) {
        out.push(rule.cssText);
      } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
        walk((rule as CSSGroupingRule).cssRules);
      }
    });
  };
  Array.from(document.styleSheets).forEach((sheet) => {
    try {
      walk(sheet.cssRules);
    } catch {
      // Cross-origin stylesheet (Google Fonts link) - kept as a <link> instead.
    }
  });
  return out.join('\n');
}

function inlineComputedStyles(originalRoot: HTMLElement, clonedRoot: HTMLElement, clonedDocument: Document, embeddedFontCss: string) {
  const originalNodes = [originalRoot, ...Array.from(originalRoot.querySelectorAll<Element>('*'))];
  const pageScale = (originalRoot.getBoundingClientRect().width / (originalRoot.offsetWidth || 794)) || 1;

  // Match source and cloned nodes by a stable temporary ID. Query order can
  // differ in html2canvas clones, which previously caused page 2 to lose styles.
  // One pass to index cloned nodes (was one full-page search per node = very slow/heavy on 100+ questions).
  const clonedById = new Map<string, Element>();
  clonedRoot.querySelectorAll<Element>('[data-pdf-node-id]').forEach((node) => {
    const nodeId = node.getAttribute('data-pdf-node-id');
    if (nodeId) clonedById.set(nodeId, node);
  });

  originalNodes.forEach((original) => {
    const id = original.getAttribute('data-pdf-node-id');
    if (!id) return;
    const cloned = original === originalRoot ? clonedRoot : clonedById.get(id);
    if (!cloned) return;

    // Handle KaTeX SVG elements (square roots, cube roots, tall delimiters) specially:
    // html2canvas 1.4.x fails on KaTeX's width="400em" & viewBox="0 0 400000 ..." SVGs.
    if (original instanceof SVGElement && cloned instanceof SVGElement) {
      const resolvedColor = window.getComputedStyle(original).color || '#0f172a';
      if (original.tagName.toLowerCase() === 'svg') {
        const vbAttr = original.getAttribute('viewBox') || '';
        const vbParts = vbAttr.trim().split(/[\s,]+/).map(Number);
        const isWideStretchy = vbParts.length === 4 && vbParts[2] >= 10000 && vbParts[3] > 0;
        const refBox = (isWideStretchy && original.parentElement ? original.parentElement : original).getBoundingClientRect();
        const w = Math.max(1, refBox.width / pageScale);
        const h = Math.max(1, refBox.height / pageScale);
        if (isWideStretchy) {
          const visibleVbW = Math.max(1, (w / h) * vbParts[3]);
          cloned.setAttribute('viewBox', `${vbParts[0]} ${vbParts[1]} ${visibleVbW.toFixed(2)} ${vbParts[3]}`);
          cloned.setAttribute('preserveAspectRatio', 'none');
        }
        cloned.setAttribute('width', `${w.toFixed(2)}`);
        cloned.setAttribute('height', `${h.toFixed(2)}`);
        cloned.style.setProperty('width', `${w.toFixed(2)}px`, 'important');
        cloned.style.setProperty('height', `${h.toFixed(2)}px`, 'important');
        cloned.style.setProperty('display', 'block', 'important');
        cloned.style.setProperty('position', 'static', 'important');
        cloned.style.setProperty('fill', resolvedColor, 'important');
        cloned.style.setProperty('color', resolvedColor, 'important');
      } else {
        cloned.setAttribute('fill', resolvedColor);
        cloned.style.setProperty('fill', resolvedColor, 'important');
      }
      return;
    }

    if (!(original instanceof HTMLElement) || !(cloned instanceof HTMLElement)) return;

    const computed = window.getComputedStyle(original);
    for (let p = 0; p < computed.length; p++) {
      const property = computed.item(p);
      if (!property || property.startsWith('--')) continue;
      const value = computed.getPropertyValue(property);
      if (!value || /\b(?:oklch|oklab)\(/i.test(value)) continue;
      try {
        cloned.style.setProperty(property, value);
      } catch {
        // Ignore CSS properties not supported by the WebView.
      }
    }
    cloned.style.setProperty('box-sizing', 'border-box');

    // Keep KaTeX fraction bars and overbars >= 1px so html2canvas never drops thin borders
    if (
      original.classList.contains('frac-line') ||
      original.classList.contains('sqrt-line') ||
      original.classList.contains('overline-line') ||
      original.classList.contains('underline-line')
    ) {
      const bw = Math.max(1, parseFloat(computed.borderBottomWidth) || 0);
      cloned.style.setProperty('border-bottom-width', `${bw}px`, 'important');
      cloned.style.setProperty('border-bottom-style', 'solid', 'important');
      cloned.style.setProperty('min-height', '1px', 'important');
    }
  });

  // Styles are now inline as browser-resolved RGB/px values. Removing CSS
  // avoids html2canvas parsing Tailwind v4's unsupported oklch declarations.
  // IMPORTANT: keep the fonts in the clone, otherwise it is laid out with fallback fonts
  // while the canvas paints with the real font -> words stick together / lines wrap wrongly.
  const fontCss = embeddedFontCss || collectFontFaceCss();
  clonedDocument.head.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => {
    // If embedding failed (offline), keep the Google Fonts <link> as a fallback.
    if (!embeddedFontCss && node instanceof HTMLLinkElement && /fonts\.googleapis\.com/i.test(node.href)) return;
    node.remove();
  });
  if (fontCss) {
    const fontStyle = clonedDocument.createElement('style');
    fontStyle.textContent = fontCss;
    clonedDocument.head.appendChild(fontStyle);
  }
}

async function captureOnce(pageEl: HTMLElement, scale: number, inlineStyles: boolean): Promise<HTMLCanvasElement> {
  const width = pageEl.offsetWidth || 794;
  const height = pageEl.offsetHeight || 1123;
  const embeddedFontCss = await getEmbeddedFontCss();

  const sourceNodes = [pageEl, ...Array.from(pageEl.querySelectorAll<Element>('*'))];
  sourceNodes.forEach((node, index) => node.setAttribute('data-pdf-node-id', `pdf-node-${index}`));

  try {
    return await html2canvas(pageEl, {
    scale,
    useCORS: true,
    allowTaint: false,
    backgroundColor: '#ffffff',
    logging: false,
    width,
    height,
    windowWidth: Math.max(794, width),
    windowHeight: Math.max(1123, height),
    scrollX: 0,
    scrollY: 0,
    onclone: async (clonedDocument) => {
      const clonedRoot = clonedDocument.querySelector(`[data-pdf-capture="true"]`) as HTMLElement | null;
      if (!clonedRoot) return;

      // ROOT CAUSE of squeezed words / overlapping matras / short border:
      // the preview container has transform: scale(zoom). Inside the clone that scale
      // shrinks text boxes (measured) while glyphs are painted at full size.
      // Remove every ancestor transform/zoom so the page is captured at exactly 100%.
      let ancestor: HTMLElement | null = clonedRoot.parentElement;
      while (ancestor) {
        ancestor.style.setProperty('transform', 'none', 'important');
        ancestor.style.setProperty('zoom', '1', 'important');
        ancestor.style.setProperty('transition', 'none', 'important');
        ancestor.style.setProperty('overflow', 'visible', 'important');
        ancestor = ancestor.parentElement;
      }

      clonedRoot.classList.remove('hidden');
      clonedRoot.classList.remove('print:block');
      clonedRoot.classList.add('block');
      clonedRoot.style.setProperty('display', 'flex', 'important');
      clonedRoot.style.setProperty('position', 'fixed', 'important');
      clonedRoot.style.setProperty('left', '0', 'important');
      clonedRoot.style.setProperty('top', '0', 'important');
      clonedRoot.style.setProperty('margin', '0', 'important');
      clonedRoot.style.setProperty('transform', 'none', 'important');
      clonedRoot.style.setProperty('box-shadow', 'none', 'important');
      clonedRoot.style.setProperty('width', `${width}px`, 'important');
      clonedRoot.style.setProperty('height', `${height}px`, 'important');
      clonedRoot.style.setProperty('overflow', 'hidden', 'important');

      if (inlineStyles) {
        try {
          inlineComputedStyles(pageEl, clonedRoot, clonedDocument, embeddedFontCss);
        } catch (e) {
          console.warn('inlineComputedStyles failed', e);
        }
      }

      // Re-apply capture geometry after inlining computed styles.
      clonedRoot.style.setProperty('display', 'flex', 'important');
      clonedRoot.style.setProperty('position', 'fixed', 'important');
      clonedRoot.style.setProperty('left', '0', 'important');
      clonedRoot.style.setProperty('top', '0', 'important');
      clonedRoot.style.setProperty('transform', 'none', 'important');
      clonedRoot.style.setProperty('margin', '0', 'important');
      clonedRoot.style.setProperty('overflow', 'hidden', 'important');

      // Fix OMR bubble text only in the PDF clone. html2canvas/WebView can paint
      // flex-centered text below the visual center even though the live preview is correct.
      // A single-line box whose line-height equals the bubble height gives the glyph a
      // stable vertical center in the exported raster PDF.
      clonedRoot.querySelectorAll<HTMLElement>('.rounded-full').forEach((bubble) => {
        const bubbleHeight = bubble.getBoundingClientRect().height;
        if (!bubbleHeight) return;
        // Line box must match the INNER height (minus border). html2canvas then paints the glyph
        // about 0.32em below the true centre, so the line box is shortened by 2 x that amount to
        // lift the text back to the exact centre of the bubble.
        const bubbleStyle = (bubble.ownerDocument.defaultView || window).getComputedStyle(bubble);
        const borderY =
          (parseFloat(bubbleStyle.borderTopWidth) || 0) + (parseFloat(bubbleStyle.borderBottomWidth) || 0);
        const fontPx = parseFloat(bubbleStyle.fontSize) || 10;
        const innerHeight = Math.max(1, bubbleHeight - borderY - 2 * 0.32 * fontPx);
        bubble.style.setProperty('display', 'block', 'important');
        bubble.style.setProperty('line-height', `${innerHeight}px`, 'important');
        bubble.style.setProperty('height', `${bubbleHeight}px`, 'important');
        bubble.style.setProperty('padding', '0', 'important');
        bubble.style.setProperty('margin', '0', 'important');
        bubble.style.setProperty('text-align', 'center', 'important');
        bubble.style.setProperty('text-indent', '0', 'important');
        bubble.style.setProperty('white-space', 'nowrap', 'important');
        bubble.style.setProperty('overflow', 'hidden', 'important');
        bubble.style.setProperty('box-sizing', 'border-box', 'important');
        bubble.style.setProperty('flex-shrink', '0', 'important');
      });

      // Wait until the fonts are really loaded inside the clone before html2canvas measures text.
      try {
        if (clonedDocument.fonts?.load) {
          const sample = 'Aa Total Qs अआ कि';
          const loads: Promise<unknown>[] = [];
          ['Inter', 'Noto Sans Devanagari', 'KaTeX_Main', 'KaTeX_Math', 'KaTeX_Size1', 'KaTeX_Size2', 'KaTeX_Size3', 'KaTeX_Size4', 'KaTeX_AMS'].forEach((family) => {
            [400, 500, 600, 700, 800].forEach((w) => {
              loads.push(clonedDocument.fonts.load(`${w} 16px "${family}"`, sample).catch(() => []));
            });
          });
          await Promise.all(loads);
        }
        if (clonedDocument.fonts?.ready) await clonedDocument.fonts.ready;
      } catch {
        // ignore
      }
    },
    });
  } finally {
    sourceNodes.forEach((node) => node.removeAttribute('data-pdf-node-id'));
  }
}

/** Tries high quality first, then lighter settings (phones can run out of memory or fail on some styles). */
async function captureA4Page(pageEl: HTMLElement): Promise<HTMLCanvasElement> {
  // Dense pages (100+ questions, ~800+ elements) need much more memory: start at a lighter scale
  // so the phone's WebView does not run out of memory and close the app.
  const isDensePage = pageEl.querySelectorAll('*').length > 600;
  const attempts: Array<[number, boolean]> = isDensePage
    ? [
        [2, true],
        [1.7, true],
        [1.4, true],
      ]
    : [
        [2.5, true],
        [2.2, true],
        [1.8, true],
        [1.5, true],
      ];
  let lastError: unknown;
  for (const [scale, inlineStyles] of attempts) {
    try {
      const canvas = await captureOnce(pageEl, scale, inlineStyles);
      if (canvas.width > 0 && canvas.height > 0) return canvas;
      lastError = new Error('Empty canvas');
    } catch (e) {
      console.warn(`PDF capture failed (scale ${scale}, inline ${inlineStyles})`, e);
      lastError = e;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Captures every A4 sheet, including pages hidden by the preview navigator. */
export async function generateA4PDFFromElements(
  pageElements: HTMLElement[],
  fileName: string,
  onProgress?: (progress: PDFGenerationProgress) => void
): Promise<void> {
  if (!pageElements || pageElements.length === 0) {
    throw new Error('No page elements provided for PDF generation');
  }

  if (document.fonts) await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const originalStyles = pageElements.map((el) => ({
    el,
    style: el.getAttribute('style'),
    className: el.getAttribute('class'),
  }));

  try {
    for (let i = 0; i < pageElements.length; i++) {
      const pageEl = pageElements[i];
      pageEl.setAttribute('data-pdf-capture', 'true');

      onProgress?.({
        currentPage: i + 1,
        totalPages: pageElements.length,
        status: `Rendering page ${i + 1} of ${pageElements.length}...`,
      });

      // Ensure the source node is measurable even when it is the non-selected preview page.
      pageEl.classList.remove('hidden');
      pageEl.classList.add('block');
      // Reveal each page in place before capture; never move it off-screen.
      // Off-screen absolute positioning caused Android WebView to lose page 2 layout.
      pageEl.style.setProperty('display', 'flex', 'important');
      pageEl.style.setProperty('position', 'relative', 'important');
      pageEl.style.setProperty('left', 'auto', 'important');
      pageEl.style.setProperty('top', 'auto', 'important');
      pageEl.style.setProperty('transform', 'none', 'important');
      await new Promise((resolve) => requestAnimationFrame(resolve));

      fitQuestionColumns(pageEl);
      await new Promise((resolve) => requestAnimationFrame(resolve));

      // Paint the watermark as the page background so MCQ text/options are
      // rendered above it by html2canvas (instead of covering them afterward).
      const watermarkSvg = `
        <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="500" viewBox="0 0 1200 500">
          <text x="600" y="270" text-anchor="middle"
            transform="rotate(-38 600 250)"
            font-family="Arial, Helvetica, sans-serif" font-size="76" font-weight="700"
            fill="#000000" fill-opacity="0.29">ENGLISH STUDY CENTRE</text>
        </svg>`;
      const watermarkUrl = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(watermarkSvg)}")`;
      pageEl.style.setProperty('background-image', watermarkUrl, 'important');
      pageEl.style.setProperty('background-position', 'center center', 'important');
      pageEl.style.setProperty('background-repeat', 'no-repeat', 'important');
      pageEl.style.setProperty('background-size', '88% auto', 'important');

      let canvas: HTMLCanvasElement;
      try {
        canvas = await captureA4Page(pageEl);
      } finally {
        // Must be removed right after each page, otherwise page 2 captures page 1's marker.
        pageEl.removeAttribute('data-pdf-capture');
      }
      const imgData = canvas.toDataURL('image/jpeg', 0.92);
      // Release the big bitmap right away (important on phones with limited memory).
      canvas.width = 0;
      canvas.height = 0;

      if (i > 0) pdf.addPage('a4', 'portrait');
      pdf.addImage(imgData, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');

      // Give the WebView a moment to free memory before the next page.
      await new Promise((resolve) => setTimeout(resolve, 150));

    }
  } finally {
    originalStyles.forEach(({ el, style, className }) => {
      el.removeAttribute('data-pdf-capture');
      el.querySelectorAll('[data-pdf-node-id]').forEach((node) => node.removeAttribute('data-pdf-node-id'));
      if (className === null) el.removeAttribute('class');
      else el.setAttribute('class', className);
      if (style === null) el.removeAttribute('style');
      else el.setAttribute('style', style);
    });
  }

  onProgress?.({
    currentPage: pageElements.length,
    totalPages: pageElements.length,
    status: 'Saving PDF...',
  });

  const sanitizedName = safeFileName(fileName);
  const blob = pdf.output('blob');

  // Android app: save the PDF straight into the phone's Documents folder.
  // If the phone blocks that, fall back to the share/save sheet.
  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(blob);

    try {
      await Filesystem.writeFile({
        path: sanitizedName,
        data: base64,
        directory: Directory.Documents,
        recursive: true,
      });
      alert(`PDF download ho gayi: Documents/${sanitizedName}`);
      return;
    } catch (saveErr) {
      console.warn('Direct save to Documents failed, using share sheet', saveErr);
    }

    await Filesystem.writeFile({
      path: sanitizedName,
      data: base64,
      directory: Directory.Cache,
      recursive: true,
    });

    const uriResult = await Filesystem.getUri({
      path: sanitizedName,
      directory: Directory.Cache,
    });

    const canShare = await Share.canShare();
    if (!canShare.value) {
      throw new Error('Unable to save PDF on this device.');
    }

    await Share.share({
      title: sanitizedName,
      text: 'English Study Centre PDF',
      files: [uriResult.uri],
      dialogTitle: 'Save PDF',
    });
    return;
  }

  // Normal browser download.
  const blobUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = sanitizedName;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  }
}

/** Direct print trigger for browser native high-fidelity print dialog. */
export function printElementContainer(containerId: string): void {
  const container = document.getElementById(containerId);
  if (!container) return;
  window.print();
}
