import type { Page } from '../document/model';
import { pageRenderBox } from './paint';
import { pdfExportScale, paintExportPage } from './pdf-export';
import { t } from '../ui/i18n';

/** One bounded, vertically stacked image, even for mixed-size pages and boards. */
export function clipboardImageLayout(boxes: readonly { w: number; h: number }[]) {
  if (!boxes.length || boxes.some(b => !(b.w > 0 && b.h > 0 && Number.isFinite(b.w + b.h)))) {
    throw new Error('Invalid page dimensions');
  }
  const width = boxes.reduce((max, b) => Math.max(max, b.w), 0);
  const height = boxes.reduce((sum, b) => sum + b.h, 0);
  const scale = pdfExportScale(width, height);
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale };
}

export async function pagesToClipboardPng(pages: readonly Page[], signal?: AbortSignal, pageNumbers?: readonly number[]): Promise<Blob> {
  signal?.throwIfAborted();
  const boxes = pages.map(page => pageRenderBox(page));
  const layout = clipboardImageLayout(boxes);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = layout.width; canvas.height = layout.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(t('exportPngFailed'));
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    let y = 0;
    for (let i = 0; i < pages.length; i++) {
      signal?.throwIfAborted();
      const box = boxes[i], scale = layout.scale;
      const x = (canvas.width - box.w * scale) / 2;
      ctx.save();
      try {
        ctx.beginPath(); ctx.rect(x, y, box.w * scale, box.h * scale); ctx.clip();
        ctx.setTransform(scale, 0, 0, scale, x - box.x * scale, y - box.y * scale);
        await paintExportPage(ctx, pages[i], box, scale, signal, pageNumbers?.[i] ?? i + 1);
      } finally { ctx.restore(); }
      y += box.h * scale;
      // Ink-only pages may never yield to the event loop. Keep cancellation responsive.
      if ((i + 1) % 4 === 0) await new Promise(resolve => window.setTimeout(resolve, 0));
    }
    signal?.throwIfAborted();
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      b => b ? resolve(b) : reject(new Error(t('exportPngFailed'))), 'image/png'));
    signal?.throwIfAborted();
    return blob;
  } finally { canvas.width = canvas.height = 0; }
}
