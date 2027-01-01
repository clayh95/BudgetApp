import { Component, ElementRef, inject, ViewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatPaginator } from '@angular/material/paginator';
import { MatTableDataSource } from '@angular/material/table';
import { DbService } from '../core/db.service';
import { EditorDrawerService, VendorDraft } from '../section-drawer/editor-drawer.service';
import { SharedModule } from '../shared/shared.module';

@Component({
  selector: 'app-settings',
  imports: [SharedModule],
  templateUrl: './settings.component.html',
  styleUrl: './settings.component.scss',
})
export class SettingsComponent {
  readonly editors = inject(EditorDrawerService);

  readonly source = new MatTableDataSource<VendorDraft>();

  readonly columns = ['vendor', 'pattern', 'logo'];

  @ViewChild(MatPaginator) set paginator(value: MatPaginator) {
    this.source.paginator = value;
  }

  constructor() {
    const db = inject(DbService);
    this.source.filterPredicate = ({ mapping }, query) =>
      [mapping.vendorName, mapping.pattern, mapping.logoUrl].some((value) => value.toLowerCase().includes(query));
    db.vendorMappings.pipe(takeUntilDestroyed()).subscribe((rules) => {
      this.source.data = rules
        .map((mapping, index) => ({ mapping, index }))
        .sort((a, b) => a.mapping.vendorName.localeCompare(b.mapping.vendorName));
    });
  }

  @ViewChild('card', { read: ElementRef }) card: ElementRef<HTMLElement>;

  scrollToTop() {
    this.card.nativeElement.scrollTop = 0;
  }

  filter(query: string) {
    this.source.filter = query.trim().toLowerCase();
    this.source.paginator.firstPage();
  }
}
