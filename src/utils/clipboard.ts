import { t } from '../ui/i18n';

/** Invoke write inside the click, not after rendering: Safari requires user activation. */
export async function writePngToClipboard(make: () => Promise<Blob>): Promise<void> {
  const Item = window.ClipboardItem;
  if (!Item || !navigator.clipboard?.write) throw new Error(t('clipboardUnavailable'));
  const png = Promise.resolve().then(make);
  // A constructor/permission failure must not leave the renderer's rejection unhandled.
  void png.catch(() => {});
  await navigator.clipboard.write([new Item({ 'image/png': png })]);
}
