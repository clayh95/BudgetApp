import { Component } from '@angular/core';
import { DbService } from '../core/db.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MAT_DATE_FORMATS } from '@angular/material/core';
import {MatDatepicker} from '@angular/material/datepicker';
import {default as _rollupMoment, Moment} from 'moment';
const moment = _rollupMoment
import { FormControl } from '@angular/forms';
import { SharedModule } from '../shared/shared.module';

export const MMYY_FORMAT = {
  parse: {
    dateInput: 'MM/YYYY',
  },
  display: {
    dateInput: 'MM/YYYY',
    monthYearLabel: 'MMM YYYY',
    dateA11yLabel: 'LL',
    monthYearA11yLabel: 'MMMM YYYY',
    noSlash: 'MMYYYY'
  },
};

@Component({
  selector: 'app-month-year-picker',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './month-year-picker.component.html',
  styleUrls: ['./month-year-picker.component.scss'],
  providers: [{provide: MAT_DATE_FORMATS, useValue: MMYY_FORMAT}]
})
export class MonthYearPickerComponent {

  date = new FormControl(moment());

  constructor(private service: DbService) {
    this.service.monthYear.pipe(takeUntilDestroyed()).subscribe((month) => {
      this.date.setValue(moment(month, MMYY_FORMAT.display.dateInput, true));
    });
  }

  async chosenMonthHandler(normalizedMonth: Moment, datepicker: MatDatepicker<Moment>) {
    datepicker.close();
    await this.service.requestMonthChange(normalizedMonth.format(MMYY_FORMAT.display.dateInput));
  }

  async NavigateMonth(increment: number) {
    const d = moment(this.date.value).add(increment, 'month');
    await this.service.requestMonthChange(d.format(MMYY_FORMAT.display.dateInput));
  }
}
