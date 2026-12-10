import type { HandNoteDocument } from '../document/model';

/**
 * Whether an annotation file holds ink or objects for the note at `mdPath` (the tab then opens with
 * its annotations shown). Mirrors InkFileStore.load: a file that belongs to another existing note
 * is not this note's.
 */
export function ownsAnnotation(doc: HandNoteDocument, mdPath: string, isOtherNote: (path: string) => boolean): boolean {
  return !!doc.annotates && (doc.annotates === mdPath || !isOtherNote(doc.annotates));
}

export function annotationHasInk(doc: HandNoteDocument): boolean {
  return doc.pages.some((p) => p.strokes.length > 0 || (p.items?.length ?? 0) > 0);
}
