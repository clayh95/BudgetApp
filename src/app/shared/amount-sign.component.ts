import { Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'app-amount-sign',
  standalone: true,
  template: `
    <div role="group" aria-label="Amount sign">
      <button type="button" aria-label="Negative" [attr.aria-pressed]="negative" (click)="signChange.emit('neg')">
        <span>−</span>
      </button>
      <button type="button" aria-label="Positive" [attr.aria-pressed]="!negative" (click)="signChange.emit('pos')">
        <span>+</span>
      </button>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        margin-right: 6px;
      }
      div {
        display: flex;
        align-items: center;
      }
      button {
        display: grid;
        place-items: center;
        grid-template-columns: 1fr;
        width: 34px;
        height: 36px;
        padding: 0;
        background: transparent;
        border: 0;
        color: #526058;
        cursor: pointer;
      }
      span {
        display: grid;
        place-items: center;
        box-sizing: border-box;
        width: 100%;
        height: 28px;
        font:
          18px/1 Roboto,
          sans-serif;
        border: 1px solid #d6dfd9;
        border-radius: 4px 0 0 4px;
      }
      button + button span {
        border-left: 0;
        border-radius: 0 4px 4px 0;
      }
      button[aria-pressed='true'] span {
        background: #e4f2e9;
        color: #24633e;
      }
      button:focus-visible {
        outline: 2px solid #3b8d5f;
        outline-offset: -2px;
      }
      @media (pointer: coarse), (max-width: 700px) {
        button {
          width: 44px;
          height: 44px;
        }
        span {
          height: 32px;
          font-size: 20px;
        }
      }
    `,
  ],
})
export class AmountSignComponent {
  @Input() negative = false;

  @Output() signChange = new EventEmitter<'neg' | 'pos'>();
}
