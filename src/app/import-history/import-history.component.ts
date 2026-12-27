import { AfterViewInit, Component, computed, effect, ElementRef, inject, signal, ViewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatPaginator } from '@angular/material/paginator';
import { MatTableDataSource } from '@angular/material/table';
import { MatSort } from '@angular/material/sort';
import { SharedModule } from '../shared/shared.module';
import { SectionDrawerComponent } from '../section-drawer/section-drawer.component';
import { ImportHistoryService, Row } from './import-history.service';

@Component({
  selector: 'app-import-history',
  imports: [SharedModule, SectionDrawerComponent],
  templateUrl: './import-history.component.html',
  styleUrl: './import-history.component.scss',
})
export class ImportHistoryComponent implements AfterViewInit {
  @ViewChild(MatPaginator) paginator: MatPaginator;

  @ViewChild(MatSort) sort: MatSort;

  @ViewChild('card', { read: ElementRef }) card: ElementRef<HTMLElement>;

  readonly columns = ['startedAt', 'status', 'postedAdded', 'pendingAdded', 'linked', 'duration'];

  readonly source = new MatTableDataSource<Row>();

  readonly trackRun = (_index: number, row: Row) => row.id;

  readonly history = toSignal(inject(ImportHistoryService).history, {
    initialValue: { rows: [] as Row[], message: 'Loading imports…' },
  });

  readonly search = signal('');

  readonly status = signal('');

  readonly selected = signal('');

  readonly detail = computed(() => this.history().rows.find((row) => row.id === this.selected()));

  readonly rows = computed(() => {
    const term = this.search().trim().toLowerCase();
    const status = this.status();
    return this.history().rows.filter((row) => (!status || row.status === status) && row.search.includes(term));
  });

  constructor() {
    effect(() => {
      this.source.data = this.rows();
    });
  }

  ngAfterViewInit() {
    this.source.sort = this.sort;
    this.source.paginator = this.paginator;
  }

  scrollToTop() {
    this.card.nativeElement.scrollTop = 0;
  }

  amazon(row: Row) {
    return row.amazon === 'Completed' ? row.linked + ' linked' : row.amazon;
  }
}
