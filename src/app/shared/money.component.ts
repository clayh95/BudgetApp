import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { SearchHighlightPipe } from './search-highlight.pipe';

@Component({
  selector: 'app-money',
  standalone: true,
  imports: [CurrencyPipe, SearchHighlightPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let value = amount();
    @if (value != null) {
      @let text = value | currency: 'USD';
      <span
        class="amount-chip"
        [class.green]="variant() === 'signed' && value >= 0"
        [class.red]="variant() === 'signed' && value < 0"
      >
        @if (highlight()) {
          <span [innerHTML]="text | searchHighlight: highlight()"></span>
        } @else {
          <span>{{ text }}</span>
        }
      </span>
    }
  `,
  styles: `
    .amount-chip {
      display: inline-block;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
      font-weight: 500;
      line-height: 1.25;
      padding: 3px 8px;
      border-radius: 999px;
      background: #eff1f3;
      color: #454b52;
    }
    .green {
      background: rgba(58, 141, 95, 0.1);
      color: #2f754e;
    }
    .red {
      background: rgba(198, 40, 40, 0.1);
      color: #c62828;
    }
  `,
})
export class MoneyComponent {
  /** Dollars, not minor units. */
  readonly amount = input.required<number | null | undefined>();

  readonly variant = input<'signed' | 'neutral'>('signed');

  readonly highlight = input('');
}
