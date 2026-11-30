/**
 * Fits MCQ columns into the printable A4 body without collapsing the text.
 * Also scales down any extra-wide indivisible KaTeX formulas (long roots / trig fractions)
 * so they never clip horizontally inside the 2-column layout.
 */
export function fitQuestionColumns(sheet: HTMLElement): number {
  const cols = Array.from(sheet.querySelectorAll<HTMLElement>('[data-fit-col]'));
  if (!cols.length) return 0;

  const base = Number(sheet.getAttribute('data-base-font')) || 10;
  const min = Number(sheet.getAttribute('data-min-font')) || Math.max(6.2, base * 0.72);

  const fitWideFormulas = () => {
    cols.forEach((col) => {
      const colWidth = col.clientWidth;
      if (!colWidth) return;
      col.querySelectorAll<HTMLElement>('.katex').forEach((katexEl) => {
        katexEl.style.removeProperty('font-size');
        const container = katexEl.closest<HTMLElement>('.math-option-cell, [data-q]') || col;
        const maxAllowed = Math.max(56, (container.clientWidth || colWidth) - 8);
        let actual = katexEl.scrollWidth;
        katexEl.querySelectorAll<HTMLElement>('.sqrt, .mfrac').forEach((sub) => {
          if (sub.scrollWidth > actual) actual = sub.scrollWidth;
        });
        if (actual > maxAllowed && actual > 0) {
          const ratio = Math.max(0.55, maxAllowed / actual);
          katexEl.style.setProperty('font-size', `${(ratio * 100).toFixed(1)}%`, 'important');
        }
      });
    });
  };

  const apply = (size: number) => {
    cols.forEach((col) => {
      col.style.fontSize = `${size}px`;
      col.querySelectorAll<HTMLElement>('[data-q]').forEach((question) => {
        question.style.fontSize = `${size}px`;
      });
    });
    fitWideFormulas();
  };

  const overflowing = () => cols.some((col) => col.scrollHeight > col.clientHeight + 2);

  let size = base;
  apply(size);
  while (overflowing() && size > min) {
    size = Math.max(min, Math.round((size - 0.25) * 100) / 100);
    apply(size);
  }
  return size;
}

export function fitAllPages(root: HTMLElement | null) {
  if (!root) return;
  root.querySelectorAll<HTMLElement>('.a4-sheet').forEach((sheet) => fitQuestionColumns(sheet));
}
