import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { provideMomentDateAdapter } from '@angular/material-moment-adapter';
import { MMYY_FORMAT } from '../month-year-picker/month-year-picker.component';
import { SharedModule } from '../shared/shared.module';
import { toSignal } from '@angular/core/rxjs-interop';
import { combineLatest, map } from 'rxjs';
import moment from 'moment';
import Chart from 'chart.js';
import { DbService } from '../core/db.service';
import { monthSpend, reportMonths, reportRows, Spend } from './trends-model';

@Component({
  selector: 'app-reports',
  standalone: true,
  imports: [SharedModule],
  providers: [provideMomentDateAdapter(MMYY_FORMAT, { strict: true })],
  templateUrl: './reports.component.html',
  styleUrls: ['./reports.component.scss'],
})
export class ReportsComponent {
  private db = inject(DbService);

  private selectedMonth = this.db.getMonthPKValue();

  private live = toSignal(
    combineLatest([this.db.categories, this.db.transactions]).pipe(
      map(([categories, transactions]) => monthSpend(categories, transactions)),
    ),
  );

  private cache = new Map<string, Promise<Spend>>();

  private history = signal(new Map<string, Spend>());

  private canvas = viewChild<ElementRef<HTMLCanvasElement>>('plot');

  readonly today = moment().format('MMM YYYY');

  readonly end = signal(moment(this.selectedMonth, 'MMYYYY').format('YYYY-MM'));

  readonly endDate = computed(() => moment(this.end(), 'YYYY-MM', true));

  changeMonth(offset: number) {
    this.end.set(this.endDate().clone().add(offset, 'month').format('YYYY-MM'));
  }

  readonly count = signal(12);

  readonly search = signal('');

  readonly filtered = computed(() => {
    const term = this.search().trim().toLowerCase();
    return this.report().rows.filter((row) => row.name.toLowerCase().includes(term));
  });

  readonly columns = computed(() => ['category', ...this.months().map((m) => m.key), 'average', 'total']);

  readonly months = computed(() => reportMonths(this.end(), this.count()));

  readonly selected = signal(new Set<string>());

  readonly separate = signal(true);

  readonly loading = signal(true);

  readonly failed = signal(false);

  readonly report = computed(() =>
    reportRows(
      this.months(),
      this.months().map((m) => (m.key === this.selectedMonth ? this.live() : this.history().get(m.key))),
      this.selected(),
    ),
  );

  readonly overlays = signal<string[]>(['total']);

  readonly combined = computed(() => !this.separate() && this.report().picked.length > 1);

  readonly series = computed(() => {
    const { total, income, net, picked, selection } = this.report();
    const colors = ['#c16a16', '#8056ae', '#168596', '#b9446c'];
    const categories = (this.combined() ? [selection] : picked).map((row, i) => ({
      row,
      color: colors[i] ?? 'hsl(' + ((i * 137.5) % 360) + ',60%,40%)',
    }));
    const general = [
      { row: total, color: '#218352' },
      { row: income, color: '#3969c6' },
      { row: net, color: '#656375' },
    ].filter((item) => this.overlays().includes(item.row.key));
    return [...categories, ...general];
  });

  readonly lines = computed(() =>
    this.series().map(({ row, color }) => ({
      label: row.name,
      data: row.amounts.map((v) => (v === null ? null : v / 100)),
      borderColor: color,
      backgroundColor: 'rgba(33,131,82,.07)',
      pointBackgroundColor: 'white',
      pointRadius: 3,
      borderWidth: 2.5,
      lineTension: 0,
      fill: this.series().length === 1,
    })),
  );

  private attempt = signal(0);

  constructor() {
    effect((onCleanup) => {
      this.attempt();
      const months = this.months();
      let cancelled = false;
      onCleanup(() => (cancelled = true));
      this.loading.set(true);
      this.failed.set(false);
      const keys = months.map((m) => m.key).filter((key) => key !== this.selectedMonth);
      Promise.all(keys.map((key) => this.read(key)))
        .then((values) => {
          if (cancelled) return;
          this.history.set(new Map(keys.map((key, i) => [key, values[i]])));
          this.selected.set(new Set(this.report().picked.map((row) => row.key)));
          this.loading.set(false);
        })
        .catch(() => {
          if (!cancelled) {
            this.failed.set(true);
            this.loading.set(false);
          }
        });
    });
    effect((onCleanup) => {
      const canvas = this.canvas();
      if (!canvas || this.loading() || this.failed()) return;
      const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
      const compact = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        notation: 'compact',
        maximumFractionDigits: 2,
        minimumFractionDigits: 0,
      });
      const chart = new Chart(canvas.nativeElement, {
        type: 'line',
        data: { labels: this.months().map((m) => m.label), datasets: this.lines() },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 0 },
          legend: { display: false },
          tooltips: {
            mode: 'index',
            intersect: false,
            callbacks: {
              label: (item, data) =>
                data.datasets[item.datasetIndex].label + ' ' + currency.format(Number(item.yLabel)),
            },
          },
          scales: {
            xAxes: [
              {
                gridLines: { display: false },
                ticks: { maxRotation: 0, autoSkipPadding: 8, callback: (value) => String(value).slice(0, 3) },
              },
            ],
            yAxes: [
              {
                ticks: {
                  beginAtZero: true,
                  maxTicksLimit: 6,
                  callback: (value) =>
                    canvas.nativeElement.clientWidth <= 650
                      ? compact.format(Number(value))
                      : '$' + Number(value).toLocaleString('en-US'),
                },
              },
            ],
          },
        },
      });
      onCleanup(() => chart.destroy());
    });
  }

  private read(key: string) {
    if (!this.cache.has(key)) {
      this.cache.set(
        key,
        this.db
          .readReportMonth(key)
          .then((d) => monthSpend(d.categories, d.transactions))
          .catch((error) => {
            this.cache.delete(key);
            throw error;
          }),
      );
    }
    return this.cache.get(key);
  }

  retry() {
    this.attempt.update((n) => n + 1);
  }

  readonly trackCategory = (_: number, row: { key: string }) => row.key;

  selectOnly(key: string) {
    this.selected.set(new Set([key]));
    this.separate.set(true);
  }

  clearSelection() {
    this.selected.set(new Set());
  }

  toggle(key: string) {
    const next = new Set(this.selected());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (next.size < 2) this.separate.set(true);
    this.selected.set(next);
  }
}
