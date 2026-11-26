import { DecimalPipe } from '@angular/common';
import { Component, input } from '@angular/core';
import type { SystemStats } from '../services/island-socket.service';

@Component({
  imports: [DecimalPipe],
  selector: 'app-pc-stats',
  styleUrl: './pc-stats.css',
  templateUrl: './pc-stats.html',
})
export class PcStats {
  readonly stats = input<SystemStats | null>(null);
  readonly connected = input(false);
}
