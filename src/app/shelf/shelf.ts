import { Component, inject } from '@angular/core';
import { SHELF_LIMIT, ShelfItem, ShelfService } from '../services/shelf.service';

@Component({
  selector: 'app-shelf',
  styleUrl: './shelf.css',
  templateUrl: './shelf.html',
})
export class Shelf {
  protected readonly shelf = inject(ShelfService);
  protected readonly limit = SHELF_LIMIT;

  protected badge(item: ShelfItem): string {
    return item.extension ? item.extension.slice(0, 4).toUpperCase() : '';
  }

  protected open(item: ShelfItem): void {
    void this.shelf.open(item);
  }

  protected reveal(event: Event, item: ShelfItem): void {
    event.stopPropagation();
    void this.shelf.open(item, true);
  }

  protected remove(event: Event, item: ShelfItem): void {
    event.stopPropagation();
    this.shelf.remove(item.id);
  }
}
