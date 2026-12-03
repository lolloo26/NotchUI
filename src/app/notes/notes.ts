import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-shell';
import {
  NOTE_MAX_LENGTH,
  NOTES_LIMIT,
  NotesService,
  QuickNote,
  findLink,
} from '../services/notes.service';

@Component({
  selector: 'app-notes',
  styleUrl: './notes.css',
  templateUrl: './notes.html',
})
export class Notes {
  protected readonly notes = inject(NotesService);
  protected readonly maxLength = NOTE_MAX_LENGTH;
  protected readonly limit = NOTES_LIMIT;
  protected readonly editingId = signal<string | null>(null);
  protected readonly copiedId = signal<string | null>(null);
  protected readonly feedback = signal<string | null>(null);
  private readonly composer = viewChild<ElementRef<HTMLInputElement>>('composer');
  private readonly editor = viewChild<ElementRef<HTMLTextAreaElement>>('editor');
  private copiedTimer?: ReturnType<typeof setTimeout>;

  protected readonly findLink = findLink;

  protected submit(event: Event): void {
    event.preventDefault();
    const input = this.composer()?.nativeElement;
    if (!input) {
      return;
    }
    if (this.notes.full()) {
      this.feedback.set(`Hai raggiunto il limite di ${NOTES_LIMIT} appunti.`);
      return;
    }
    if (this.notes.add(input.value)) {
      input.value = '';
      this.feedback.set(null);
    }
  }

  protected startEditing(note: QuickNote): void {
    this.editingId.set(note.id);
    setTimeout(() => {
      const field = this.editor()?.nativeElement;
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    });
  }

  protected finishEditing(note: QuickNote, event: Event): void {
    const field = event.target;
    if (field instanceof HTMLTextAreaElement && this.editingId() === note.id) {
      this.notes.update(note.id, field.value);
    }
    this.editingId.set(null);
  }

  protected onEditKeydown(note: QuickNote, event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.editingId.set(null);
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.finishEditing(note, event);
    }
  }

  protected async copy(note: QuickNote): Promise<void> {
    try {
      await navigator.clipboard.writeText(note.text);
      this.copiedId.set(note.id);
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => this.copiedId.set(null), 1_400);
    } catch {
      this.feedback.set('Impossibile copiare negli appunti di sistema.');
    }
  }

  protected async openLink(url: string): Promise<void> {
    try {
      if (isTauri()) {
        await open(url);
      } else {
        window.open(url, '_blank', 'noopener');
      }
    } catch {
      this.feedback.set('Impossibile aprire il link nel browser.');
    }
  }

  protected linkLabel(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return 'link';
    }
  }
}
