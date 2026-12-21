import { TestBed } from '@angular/core/testing';
import { MoneyComponent } from './money.component';

describe('MoneyComponent', () => {
  function render(amount: number | null, variant: 'signed' | 'neutral' = 'signed', highlight = '') {
    const fixture = TestBed.createComponent(MoneyComponent);
    fixture.componentRef.setInput('amount', amount);
    fixture.componentRef.setInput('variant', variant);
    fixture.componentRef.setInput('highlight', highlight);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.amount-chip') as HTMLElement | null;
  }

  it('shows nonnegative amounts in green and negative cents in red', () => {
    const positive = render(1234.5);
    expect(positive.classList.contains('green')).toBe(true);
    expect(positive.textContent.trim()).toBe('$1,234.50');
    expect(render(0).classList.contains('green')).toBe(true);
    const negative = render(-0.05);
    expect(negative.classList.contains('red')).toBe(true);
    expect(negative.textContent.trim()).toBe('-$0.05');
  });

  it('keeps the sign on neutral amounts without applying either color', () => {
    const chip = render(-55, 'neutral');
    expect(chip.matches('.green, .red')).toBe(false);
    expect(chip.textContent.trim()).toBe('-$55.00');
  });

  it('preserves highlighting and omits missing amounts', () => {
    expect(render(98.75, 'signed', '98').querySelector('mark').textContent).toBe('98');
    expect(render(null)).toBeNull();
  });
});
