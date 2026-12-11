import type { Page } from '../document/model';
import { GeometryCache } from '../document/geometry-cache';
import { pageRenderBox } from './paint';
import { pdfExportScale, renderExportCanvas } from './pdf-export';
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

export async function pagesToClipboardPng(pages: readonly Page[], signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const boxes = pages.map(page => pageRenderBox(page, new GeometryCache()));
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
      const rendered = await renderExportCanvas(pages[i], signal, false, i + 1);
      try {
        signal?.throwIfAborted();
        const w = boxes[i].w * layout.scale, h = boxes[i].h * layout.scale;
        ctx.drawImage(rendered.canvas, (canvas.width - w) / 2, y, w, h);
        y += h;
      } finally { rendered.canvas.width = rendered.canvas.height = 0; }
    }
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      b => b ? resolve(b) : reject(new Error(t('exportPngFailed'))), 'image/png'));
    signal?.throwIfAborted();
    return blob;
  } finally { canvas.width = canvas.height = 0; }
}
