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

export interface GeneratedPDFResult {
  blob: Blob;
  fileName: string;
  savedLocation?: string;
}

/** True only inside native Capacitor Android/iOS binary (where browser window.print() does not exist). */
export function isNativeCapacitorApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/** True inside an Android WebView wrapper where blob: anchor downloads often fail. */
function isAndroidWebView(): boolean {
  const ua = navigator.userAgent || '';
  return /Android/i.test(ua) && /;\s*wv\)|Version\/[\d.]+/i.test(ua);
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

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

async function fetchWithTimeout(url: string, ms = 3500): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), ms) : 0;
  try {
    return await fetch(url, controller ? { signal: controller.signal } : undefined);
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

/**
 * Converts modern CSS color functions (oklch, oklab, lab, lch, color(), color-mix())
 * that html2canvas 1.4.x cannot parse into standard rgba(...) strings using the browser's
 * own 2D canvas color engine.
 */
let colorCtx: CanvasRenderingContext2D | null = null;
const colorCache = new Map<string, string>();
const UNSUPPORTED_COLOR_RE = /\b(?:oklch|oklab|lch|lab|color|color-mix)\(/i;

function resolveSingleColor(token: string): string {
  const cached = colorCache.get(token);
  if (cached !== undefined) return cached;

  if (!colorCtx) {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    colorCtx = c.getContext('2d', { willReadFrequently: true });
  }
  if (!colorCtx) return 'rgba(15, 23, 42, 1)';

  colorCtx.clearRect(0, 0, 1, 1);
  colorCtx.fillStyle = '#010203';
  colorCtx.fillStyle = token;
  colorCtx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = colorCtx.getImageData(0, 0, 1, 1).data;
  const alpha = Number((a / 255).toFixed(3));
  const resolved = alpha >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
  colorCache.set(token, resolved);
  return resolved;
}

function normalizeCssColorFunctions(value: string): string {
  if (!UNSUPPORTED_COLOR_RE.test(value)) return value;

  let out = '';
  let i = 0;
  while (i < value.length) {
    const slice = value.slice(i);
    const m = slice.match(/^(?:oklch|oklab|lch|lab|color-mix|color)\(/i);
    if (m) {
      let depth = 0;
      let j = i + m[0].length - 1;
      for (; j < value.length; j++) {
        if (value[j] === '(') depth++;
        else if (value[j] === ')') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (depth === 0) {
        const fnToken = value.slice(i, j + 1);
        out += resolveSingleColor(fnToken);
        i = j + 1;
        continue;
      }
    }
    out += value[i];
    i++;
  }
  return out;
}

let embeddedFontCssPromise: Promise<string> | null = null;

function getEmbeddedFontCss(): Promise<string> {
  if (!embeddedFontCssPromise) {
    embeddedFontCssPromise = withTimeout(
      buildEmbeddedFontCss().catch((e) => {
        console.warn('Font embedding failed', e);
        embeddedFontCssPromise = null;
        return '';
      }),
      5500,
      ''
    );
  }
  return embeddedFontCssPromise;
}

async function buildEmbeddedFontCss(): Promise<string> {
  const wantedFamilies = /Inter|Noto Sans Devanagari|KaTeX_/;
  const wantedSubsets = new Set(['latin', 'devanagari']);
  const blocks: string[] = [];

  const walkLocal = (rules: CSSRuleList, baseHref: string) => {
    Array.from(rules).forEach((rule) => {
      if (typeof CSSFontFaceRule !== 'undefined' && rule instanceof CSSFontFaceRule) {
        const text = rule.cssText;
        const family = /font-family:\s*['"]?([^;'"]+)['"]?/.exec(text)?.[1] ?? '';
        if (wantedFamilies.test(family)) {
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

  const links = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href*="fonts.googleapis.com"]')
  );
  for (const link of links) {
    try {
      const res = await fetchWithTimeout(link.href, 3000);
      if (!res.ok) continue;
      const css = await res.text();
      const re = /\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]*\})/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(css)) !== null) {
        const subset = m[1];
        const block = m[2];
        const family = /font-family:\s*['"]?([^;'"]+)['"]?/.exec(block)?.[1] ?? '';
        if (wantedSubsets.has(subset) && wantedFamilies.test(family)) blocks.push(block);
      }
    } catch {
      // Ignore offline/network errors for remote Google Fonts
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
        const res = await fetchWithTimeout(u, 3500);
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
      // Cross-origin stylesheet
    }
  });
  return out.join('\n');
}

function collectKatexCss(): string {
  const out: string[] = [];
  const walk = (rules: CSSRuleList) => {
    Array.from(rules).forEach((rule) => {
      if (typeof CSSStyleRule !== 'undefined' && rule instanceof CSSStyleRule) {
        if (/\.katex|\.math-inline-node|\.math-display-node/.test(rule.selectorText)) {
          const text = rule.cssText;
          out.push(UNSUPPORTED_COLOR_RE.test(text) ? normalizeCssColorFunctions(text) : text);
        }
      } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
        walk((rule as CSSGroupingRule).cssRules);
      }
    });
  };
  Array.from(document.styleSheets).forEach((sheet) => {
    try {
      walk(sheet.cssRules);
    } catch {
      // Ignore cross-origin stylesheets
    }
  });
  return out.join('\n');
}

function rasterizeSvgToPngDataUrl(svgEl: SVGSVGElement, w: number, h: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const serializer = new XMLSerializer();
      const svgMarkup = serializer.serializeToString(svgEl);
      const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
      const img = new Image();
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 900);
      img.onload = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try {
          const dpr = 3;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * dpr));
          canvas.height = Math.max(1, Math.round(h * dpr));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.scale(dpr, dpr);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(null);
        }
      };
      img.src = svgDataUrl;
    } catch {
      resolve(null);
    }
  });
}

interface ClonedSvgTarget {
  clonedEl: HTMLElement | SVGSVGElement;
  clonedKatex: HTMLElement;
  relLeft: number;
  relTop: number;
  w: number;
  h: number;
  rasterPromise?: Promise<string | null>;
}

function inlineComputedStyles(
  originalRoot: HTMLElement,
  clonedRoot: HTMLElement,
  clonedDocument: Document,
  embeddedFontCss: string
): ClonedSvgTarget[] {
  const originalNodes = [originalRoot, ...Array.from(originalRoot.querySelectorAll<Element>('*'))];
  const origRootRect = originalRoot.getBoundingClientRect();
  const pageScale = origRootRect.width / (originalRoot.offsetWidth || 794) || 1;
  const svgTargets: ClonedSvgTarget[] = [];
  const katexCss = collectKatexCss();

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

    if (original instanceof SVGElement && cloned instanceof SVGElement) {
      const origStyle = window.getComputedStyle(original);
      const resolvedColor = normalizeCssColorFunctions(origStyle.color || '#0f172a');
      // Wipe any pre-copied oklch/oklab CSS properties html2canvas attached during DocumentCloner
      cloned.removeAttribute('style');
      if (original.tagName.toLowerCase() === 'svg') {
        const vbAttr = original.getAttribute('viewBox') || '';
        const vbParts = vbAttr.trim().split(/[\s,]+/).map(Number);
        const isWideStretchy = vbParts.length === 4 && vbParts[2] >= 10000 && vbParts[3] > 0;
        const refEl = isWideStretchy && original.parentElement ? original.parentElement : original;
        const refBox = refEl.getBoundingClientRect();
        const w = Math.max(1, refBox.width / pageScale);
        const h = Math.max(1, refBox.height / pageScale);
        if (isWideStretchy) {
          const visibleVbW = Math.max(1, (w / h) * vbParts[3]);
          cloned.setAttribute('viewBox', `${vbParts[0]} ${vbParts[1]} ${visibleVbW.toFixed(2)} ${vbParts[3]}`);
          cloned.setAttribute('preserveAspectRatio', 'none');
        }
        cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        cloned.setAttribute('width', `${w.toFixed(2)}`);
        cloned.setAttribute('height', `${h.toFixed(2)}`);
        cloned.setAttribute('fill', resolvedColor);

        // Bake computed fill/stroke colors directly onto SVG shapes so PNG rasterization matches CSS
        const origShapes = Array.from(original.querySelectorAll('*'));
        const clonedShapes = Array.from(cloned.querySelectorAll('*'));
        origShapes.forEach((shape, idx) => {
          const clonedShape = clonedShapes[idx];
          if (!clonedShape) return;
          clonedShape.removeAttribute('style');
          const cs = window.getComputedStyle(shape);
          const f = normalizeCssColorFunctions(cs.fill || resolvedColor);
          const s = normalizeCssColorFunctions(cs.stroke || 'none');
          if (f && f !== 'none') clonedShape.setAttribute('fill', f);
          else clonedShape.setAttribute('fill', 'none');
          if (s && s !== 'none') {
            clonedShape.setAttribute('stroke', s);
            if (cs.strokeWidth) clonedShape.setAttribute('stroke-width', cs.strokeWidth);
          } else {
            clonedShape.setAttribute('stroke', 'none');
          }
        });

        const origKatex = original.closest('.katex') as HTMLElement | null;
        const clonedKatexId = origKatex?.getAttribute('data-pdf-node-id');
        const clonedKatex = (clonedKatexId ? clonedById.get(clonedKatexId) : null) as HTMLElement | null;

        if (origKatex && clonedKatex) {
          const origKatexBox = origKatex.getBoundingClientRect();
          const relLeft = (refBox.left - origKatexBox.left) / pageScale;
          const relTop = (refBox.top - origKatexBox.top) / pageScale;

          const rasterPromise = rasterizeSvgToPngDataUrl(cloned as SVGSVGElement, w, h);
          cloned.style.setProperty('width', `${w.toFixed(2)}px`, 'important');
          cloned.style.setProperty('height', `${h.toFixed(2)}px`, 'important');
          cloned.style.setProperty('display', 'block', 'important');
          cloned.style.setProperty('position', 'absolute', 'important');
          cloned.style.setProperty('top', '0px', 'important');
          cloned.style.setProperty('left', '0px', 'important');
          cloned.style.setProperty('fill', resolvedColor, 'important');
          cloned.style.setProperty('color', resolvedColor, 'important');

          svgTargets.push({
            clonedEl: cloned as SVGSVGElement,
            clonedKatex,
            relLeft,
            relTop,
            w,
            h,
            rasterPromise,
          });
        } else {
          cloned.style.setProperty('width', `${w.toFixed(2)}px`, 'important');
          cloned.style.setProperty('height', `${h.toFixed(2)}px`, 'important');
          cloned.style.setProperty('display', 'block', 'important');
          cloned.style.setProperty('position', origStyle.position === 'absolute' ? 'absolute' : 'static', 'important');
          cloned.style.setProperty('fill', resolvedColor, 'important');
          cloned.style.setProperty('color', resolvedColor, 'important');
        }
      } else {
        cloned.setAttribute('fill', resolvedColor);
        cloned.style.setProperty('fill', resolvedColor, 'important');
        cloned.style.setProperty('color', resolvedColor, 'important');
      }
      return;
    }

    if (!(original instanceof HTMLElement) || !(cloned instanceof HTMLElement)) return;

    // Keep native em-unit KaTeX CSS intact for internal .katex spans (prevents .vlist / .pstrut warping)
    const owningKatex = original.closest('.katex');
    if (owningKatex && original !== owningKatex) {
      const computed = window.getComputedStyle(original);
      const colorVal = normalizeCssColorFunctions(computed.color || '#0f172a');
      cloned.style.setProperty('color', colorVal);
      if (
        original.classList.contains('frac-line') ||
        original.classList.contains('sqrt-line') ||
        original.classList.contains('overline-line') ||
        original.classList.contains('underline-line')
      ) {
        const bw = Math.max(1, parseFloat(computed.borderBottomWidth) || 0);
        cloned.style.setProperty('border-bottom-width', `${bw}px`, 'important');
        cloned.style.setProperty('border-bottom-style', 'solid', 'important');
        cloned.style.setProperty('border-bottom-color', colorVal, 'important');
        cloned.style.setProperty('min-height', '1px', 'important');
      }
      return;
    }

    const computed = window.getComputedStyle(original);
    for (let p = 0; p < computed.length; p++) {
      const property = computed.item(p);
      if (!property || property.startsWith('--')) continue;
      const rawValue = computed.getPropertyValue(property);
      if (!rawValue) continue;
      const value = UNSUPPORTED_COLOR_RE.test(rawValue)
        ? normalizeCssColorFunctions(rawValue)
        : rawValue;
      try {
        cloned.style.setProperty(property, value);
      } catch {
        // Ignore unsupported CSS properties
      }
    }
    cloned.style.setProperty('box-sizing', 'border-box');
  });

  const fontCss = embeddedFontCss || collectFontFaceCss();
  clonedDocument.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => {
    if (!embeddedFontCss && node instanceof HTMLLinkElement && /fonts\.googleapis\.com/i.test(node.href)) return;
    node.remove();
  });
  if ('adoptedStyleSheets' in clonedDocument) {
    try {
      (clonedDocument as Document & { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets = [];
    } catch {
      // ignore read-only adoptedStyleSheets
    }
  }
  const combinedCss = [fontCss, katexCss].filter(Boolean).join('\n');
  if (combinedCss) {
    const styleEl = clonedDocument.createElement('style');
    styleEl.textContent = combinedCss;
    clonedDocument.head.appendChild(styleEl);
  }
  return svgTargets;
}

const COLOR_PROPS_TO_SANITIZE = [
  'color',
  'background-color',
  'background-image',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'outline-color',
  'text-decoration-color',
  '-webkit-text-stroke-color',
  '-webkit-text-fill-color',
  'box-shadow',
  'text-shadow',
  'caret-color',
  'column-rule-color',
  'fill',
  'stroke',
];

function sanitizeClonedDocumentColors(clonedDocument: Document) {
  const view = clonedDocument.defaultView || window;
  const allEls: Element[] = [
    clonedDocument.documentElement,
    clonedDocument.body,
    ...Array.from(clonedDocument.body.querySelectorAll('*')),
  ].filter(Boolean) as Element[];

  for (const el of allEls) {
    const styleOwner = el as HTMLElement | SVGElement;
    if (!styleOwner.style) continue;

    // 1. Sanitize any inline properties already copied by html2canvas (including <html2canvaspseudoelement>)
    const styleLen = styleOwner.style.length;
    for (let i = 0; i < styleLen; i++) {
      const prop = styleOwner.style.item(i);
      if (!prop) continue;
      const val = styleOwner.style.getPropertyValue(prop);
      if (val && UNSUPPORTED_COLOR_RE.test(val)) {
        try {
          styleOwner.style.setProperty(prop, normalizeCssColorFunctions(val), 'important');
        } catch {
          // ignore
        }
      }
    }

    // 2. Fallback: ensure cssText itself has zero oklch/oklab/color() tokens
    const rawAttr = el.getAttribute('style');
    if (rawAttr && UNSUPPORTED_COLOR_RE.test(rawAttr)) {
      el.setAttribute('style', normalizeCssColorFunctions(rawAttr));
    }

    // 3. Check computed color properties in case inherited/UA values contain unsupported color functions
    try {
      const cs = view.getComputedStyle(el);
      for (const prop of COLOR_PROPS_TO_SANITIZE) {
        const val = cs.getPropertyValue(prop);
        if (val && UNSUPPORTED_COLOR_RE.test(val)) {
          styleOwner.style.setProperty(prop, normalizeCssColorFunctions(val), 'important');
        }
      }
    } catch {
      // ignore
    }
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

        let svgTargets: ClonedSvgTarget[] = [];
        if (inlineStyles) {
          try {
            svgTargets = inlineComputedStyles(pageEl, clonedRoot, clonedDocument, embeddedFontCss);
          } catch (e) {
            console.warn('inlineComputedStyles failed', e);
          }
        }

        // Isolate the cloned A4 sheet directly on body so mobile scroll/zoom/container widths cannot clip it
        clonedDocument.documentElement.style.cssText =
          'margin:0 !important;padding:0 !important;width:794px !important;height:1123px !important;overflow:visible !important;background:#ffffff !important;';
        clonedDocument.body.style.cssText =
          'margin:0 !important;padding:0 !important;width:794px !important;height:1123px !important;overflow:visible !important;background:#ffffff !important;';
        clonedDocument.body.replaceChildren(clonedRoot);

        clonedRoot.style.setProperty('display', 'flex', 'important');
        clonedRoot.style.setProperty('position', 'relative', 'important');
        clonedRoot.style.setProperty('left', '0', 'important');
        clonedRoot.style.setProperty('top', '0', 'important');
        clonedRoot.style.setProperty('transform', 'none', 'important');
        clonedRoot.style.setProperty('margin', '0', 'important');
        clonedRoot.style.setProperty('box-shadow', 'none', 'important');
        clonedRoot.style.setProperty('width', `${width}px`, 'important');
        clonedRoot.style.setProperty('height', `${height}px`, 'important');
        clonedRoot.style.setProperty('overflow', 'hidden', 'important');
        clonedRoot.style.setProperty('background-color', '#ffffff', 'important');

        // Center OMR circular bubble labels cleanly in html2canvas
        clonedRoot.querySelectorAll<HTMLElement>('.rounded-full').forEach((bubble) => {
          const rect = bubble.getBoundingClientRect();
          const bubbleHeight = rect.height;
          if (!bubbleHeight) return;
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

        // Wait for fonts FIRST so KaTeX metrics settle before aligning/replacing radical SVGs
        try {
          if (clonedDocument.fonts?.load) {
            const sample = 'Aa Total Qs अआ कि';
            const loads: Promise<unknown>[] = [];
            ['Inter', 'Noto Sans Devanagari', 'KaTeX_Main', 'KaTeX_Math', 'KaTeX_Size1', 'KaTeX_Size2', 'KaTeX_Size3', 'KaTeX_Size4'].forEach(
              (family) => {
                [400, 700].forEach((w) => {
                  loads.push(clonedDocument.fonts.load(`${w} 16px "${family}"`, sample).catch(() => []));
                });
              }
            );
            await withTimeout(Promise.all(loads), 2000, []);
          }
          if (clonedDocument.fonts?.ready) {
            await withTimeout(clonedDocument.fonts.ready, 1500, undefined);
          }
        } catch {
          // ignore font wait failure
        }

        // Replace KaTeX SVGs with crisp 3x PNG images & lock directly relative to .katex container
        if (svgTargets.length > 0) {
          await Promise.all(
            svgTargets.map(async (target) => {
              const pngUrl = target.rasterPromise ? await target.rasterPromise : null;
              if (pngUrl && target.clonedEl.parentNode) {
                const img = clonedDocument.createElement('img');
                img.src = pngUrl;
                img.alt = '';
                img.style.setProperty('position', 'absolute', 'important');
                img.style.setProperty('top', '0px', 'important');
                img.style.setProperty('left', '0px', 'important');
                img.style.setProperty('width', `${target.w.toFixed(2)}px`, 'important');
                img.style.setProperty('height', `${target.h.toFixed(2)}px`, 'important');
                img.style.setProperty('max-width', 'none', 'important');
                img.style.setProperty('display', 'block', 'important');
                img.style.setProperty('margin', '0', 'important');
                img.style.setProperty('padding', '0', 'important');
                img.style.setProperty('pointer-events', 'none', 'important');
                target.clonedEl.replaceWith(img);
                target.clonedEl = img;
                if (typeof img.decode === 'function') {
                  await img.decode().catch(() => undefined);
                }
              }
            })
          );

          for (const target of svgTargets) {
            const katexRect = target.clonedKatex.getBoundingClientRect();
            const curRect = target.clonedEl.getBoundingClientRect();
            const curRelLeft = curRect.left - katexRect.left;
            const curRelTop = curRect.top - katexRect.top;
            const driftX = target.relLeft - curRelLeft;
            const driftY = target.relTop - curRelTop;
            if (Math.abs(driftX) > 0.3 || Math.abs(driftY) > 0.3) {
              const parentEl = target.clonedEl.parentElement as HTMLElement | null;
              if (parentEl) {
                parentEl.style.setProperty('overflow', 'visible', 'important');
              }
              const curTop = parseFloat(target.clonedEl.style.top || '0') || 0;
              const curLeft = parseFloat(target.clonedEl.style.left || '0') || 0;
              target.clonedEl.style.setProperty('position', 'absolute', 'important');
              target.clonedEl.style.setProperty('top', `${(curTop + driftY).toFixed(2)}px`, 'important');
              target.clonedEl.style.setProperty('left', `${(curLeft + driftX).toFixed(2)}px`, 'important');
            }
          }
        }

        // Final sweep across html, body, clonedRoot, SVGs, and html2canvaspseudoelement nodes
        sanitizeClonedDocumentColors(clonedDocument);
      },
    });
  } finally {
    sourceNodes.forEach((node) => node.removeAttribute('data-pdf-node-id'));
  }
}

function drawWatermarkOnCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((-38 * Math.PI) / 180);
  const fontSize = Math.round(canvas.width * 0.068);
  ctx.font = `700 ${fontSize}px Arial, Helvetica, sans-serif`;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ENGLISH STUDY CENTRE', 0, 0);
  ctx.restore();
}

async function captureA4Page(pageEl: HTMLElement): Promise<HTMLCanvasElement> {
  const isDensePage = pageEl.querySelectorAll('*').length > 600;
  const attempts: Array<[number, boolean]> = isDensePage
    ? [
        [2, true],
        [1.6, true],
        [1.3, true],
      ]
    : [
        [2.2, true],
        [1.8, true],
        [1.4, true],
      ];
  let lastError: unknown;
  for (const [scale, inlineStyles] of attempts) {
    try {
      const canvas = await captureOnce(pageEl, scale, inlineStyles);
      if (canvas.width > 0 && canvas.height > 0) {
        drawWatermarkOnCanvas(canvas);
        return canvas;
      }
      lastError = new Error('Empty canvas');
    } catch (e) {
      console.warn(`PDF capture failed (scale ${scale}, inline ${inlineStyles})`, e);
      lastError = e;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Triggers a direct browser download (with data-URI fallback for Android WebViews). */
export async function triggerDirectPdfDownload(blob: Blob, fileName: string): Promise<void> {
  const sanitized = safeFileName(fileName);

  if (isAndroidWebView()) {
    const base64 = await blobToBase64(blob);
    const dataUri = `data:application/pdf;base64,${base64}`;
    const link = document.createElement('a');
    link.href = dataUri;
    link.download = sanitized;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }

  const blobUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = sanitized;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  }
}

/** Shares/saves the PDF via native OS share sheet when supported (Android Chrome, iOS Safari, Capacitor). */
export async function shareGeneratedPdf(blob: Blob, fileName: string): Promise<boolean> {
  const sanitized = safeFileName(fileName);

  if (isNativeCapacitorApp()) {
    const base64 = await blobToBase64(blob);
    await Filesystem.writeFile({
      path: sanitized,
      data: base64,
      directory: Directory.Cache,
      recursive: true,
    });
    const uriResult = await Filesystem.getUri({
      path: sanitized,
      directory: Directory.Cache,
    });
    await Share.share({
      title: sanitized,
      text: 'English Study Centre PDF',
      files: [uriResult.uri],
      dialogTitle: 'Save / Share PDF',
    });
    return true;
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const file = new File([blob], sanitized, { type: 'application/pdf' });
    const canShare = !navigator.canShare || navigator.canShare({ files: [file] });
    if (canShare) {
      await navigator.share({
        files: [file],
        title: sanitized,
      });
      return true;
    }
  }

  return false;
}

/** Captures every A4 sheet, initiates save/download, and returns the PDF Blob for reliable retry/share UI. */
export async function generateA4PDFFromElements(
  pageElements: HTMLElement[],
  fileName: string,
  onProgress?: (progress: PDFGenerationProgress) => void
): Promise<GeneratedPDFResult> {
  if (!pageElements || pageElements.length === 0) {
    throw new Error('No page elements provided for PDF generation');
  }

  if (document.fonts?.ready) {
    await withTimeout(document.fonts.ready, 1500, undefined);
  }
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

      pageEl.classList.remove('hidden');
      pageEl.classList.add('block');
      pageEl.style.setProperty('display', 'flex', 'important');
      pageEl.style.setProperty('position', 'relative', 'important');
      pageEl.style.setProperty('left', 'auto', 'important');
      pageEl.style.setProperty('top', 'auto', 'important');
      pageEl.style.setProperty('transform', 'none', 'important');
      await new Promise((resolve) => requestAnimationFrame(resolve));

      fitQuestionColumns(pageEl);
      await new Promise((resolve) => requestAnimationFrame(resolve));

      let canvas: HTMLCanvasElement;
      try {
        canvas = await captureA4Page(pageEl);
      } finally {
        pageEl.removeAttribute('data-pdf-capture');
      }

      const imgData = canvas.toDataURL('image/jpeg', 0.92);
      canvas.width = 0;
      canvas.height = 0;

      if (i > 0) pdf.addPage('a4', 'portrait');
      pdf.addImage(imgData, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');

      await new Promise((resolve) => setTimeout(resolve, 120));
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
    status: 'Preparing PDF file...',
  });

  const sanitizedName = safeFileName(fileName);
  const blob = pdf.output('blob');

  if (isNativeCapacitorApp()) {
    const base64 = await blobToBase64(blob);
    try {
      await Filesystem.writeFile({
        path: sanitizedName,
        data: base64,
        directory: Directory.Documents,
        recursive: true,
      });
      return {
        blob,
        fileName: sanitizedName,
        savedLocation: `Documents/${sanitizedName}`,
      };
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
    if (canShare.value) {
      await Share.share({
        title: sanitizedName,
        text: 'English Study Centre PDF',
        files: [uriResult.uri],
        dialogTitle: 'Save PDF',
      });
    }
    return {
      blob,
      fileName: sanitizedName,
      savedLocation: 'Shared via Android',
    };
  }

  // Trigger automatic download immediately on browsers (user also gets Save/Share ready buttons if mobile blocks async click)
  await triggerDirectPdfDownload(blob, sanitizedName);
  return { blob, fileName: sanitizedName };
}

/** Direct print trigger: fits all pages (including page 2+) before opening browser print dialog. */
export function printElementContainer(containerId: string): boolean {
  const container = document.getElementById(containerId);
  if (!container) return false;

  const sheets = Array.from(container.querySelectorAll<HTMLElement>('.a4-sheet'));
  const restore: Array<{ el: HTMLElement; className: string | null; style: string | null }> = [];

  try {
    sheets.forEach((sheet) => {
      restore.push({
        el: sheet,
        className: sheet.getAttribute('class'),
        style: sheet.getAttribute('style'),
      });
      if (sheet.classList.contains('hidden')) {
        sheet.classList.remove('hidden');
        sheet.style.setProperty('display', 'flex', 'important');
      }
      fitQuestionColumns(sheet);
    });
  } finally {
    restore.forEach(({ el, className, style }) => {
      if (className === null) el.removeAttribute('class');
      else el.setAttribute('class', className);
      if (style === null) el.removeAttribute('style');
      else el.setAttribute('style', style);
    });
  }

  window.print();
  return true;
}
