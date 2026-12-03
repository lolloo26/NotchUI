import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';

export interface QuickNote {
  id: string;
  text: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

const STORAGE_KEY = 'notchui.notes';
export const NOTES_LIMIT = 50;
export const NOTE_MAX_LENGTH = 500;

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/i;

/** Restituisce il primo link http(s) contenuto nella nota, se presente. */
export function findLink(text: string): string | null {
  const match = URL_PATTERN.exec(text);
  return match ? match[0].replace(/[.,;:!?)\]]+$/, '') : null;
}

function isQuickNote(value: unknown): value is QuickNote {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const note = value as Record<string, unknown>;
  return (
    typeof note['id'] === 'string' &&
    typeof note['text'] === 'string' &&
    typeof note['pinned'] === 'boolean' &&
    typeof note['createdAt'] === 'number' &&
    typeof note['updatedAt'] === 'number'
  );
}

function readStoredNotes(document: Document): QuickNote[] {
  try {
    const raw = document.defaultView?.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isQuickNote).slice(0, NOTES_LIMIT) : [];
  } catch (error) {
    console.warn('Unable to load saved notes; starting empty.', error);
    return [];
  }
}

/** Appunti veloci salvati solo in locale (localStorage). */
@Injectable({ providedIn: 'root' })
export class NotesService {
  private readonly document = inject(DOCUMENT);
  private readonly notesState = signal<QuickNote[]>(readStoredNotes(this.document));

  /** Note fissate in alto, poi le più recenti. */
  readonly notes = computed(() =>
    [...this.notesState()].sort(
      (first, second) =>
        Number(second.pinned) - Number(first.pinned) || second.updatedAt - first.updatedAt,
    ),
  );
  readonly count = computed(() => this.notesState().length);
  readonly full = computed(() => this.notesState().length >= NOTES_LIMIT);

  add(text: string): boolean {
    const clean = text.trim().slice(0, NOTE_MAX_LENGTH);
    if (!clean || this.full()) {
      return false;
    }
    const now = Date.now();
    const note: QuickNote = {
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      text: clean,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    };
    this.save([note, ...this.notesState()]);
    return true;
  }

  update(id: string, text: string): void {
    const clean = text.trim().slice(0, NOTE_MAX_LENGTH);
    if (!clean) {
      this.remove(id);
      return;
    }
    this.save(
      this.notesState().map((note) =>
        note.id === id && note.text !== clean
          ? { ...note, text: clean, updatedAt: Date.now() }
          : note,
      ),
    );
  }

  togglePin(id: string): void {
    this.save(
      this.notesState().map((note) => (note.id === id ? { ...note, pinned: !note.pinned } : note)),
    );
  }

  remove(id: string): void {
    this.save(this.notesState().filter((note) => note.id !== id));
  }

  private save(notes: QuickNote[]): void {
    this.notesState.set(notes);
    try {
      this.document.defaultView?.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch (error) {
      console.error('Unable to save notes to local storage.', error);
    }
  }
}
