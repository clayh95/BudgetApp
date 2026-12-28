import { Component } from '@angular/core';
import { MatDialogRef } from '@angular/material/dialog';
import { DbService } from '../core/db.service';
import { MAT_DATE_FORMATS } from '@angular/material/core';
import { MatDatepicker } from '@angular/material/datepicker';
import { default as _rollupMoment, Moment } from 'moment';
const moment = _rollupMoment;
import { FormControl } from '@angular/forms';
import { MMYY_FORMAT } from '../month-year-picker/month-year-picker.component';
import { SharedModule } from '../shared/shared.module';

@Component({
  selector: 'app-copy-categories',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './copy-categories.component.html',
  styleUrls: ['./copy-categories.component.scss'],
  providers: [{ provide: MAT_DATE_FORMATS, useValue: MMYY_FORMAT }],
})
export class CopyCategoriesComponent {
  dp_copyForm = new FormControl(moment());

  constructor(
    private service: DbService,
    public dialogRef: MatDialogRef<CopyCategoriesComponent>,
  ) {}

  chosenMonthHandler(normalizedMonth: Moment, datepicker: MatDatepicker<Moment>) {
    this.dp_copyForm.setValue(normalizedMonth.clone());
    datepicker.close();
  }

  copying = false;

  async copyCategories() {
    if (this.copying || !this.dp_copyForm.value?.isValid()) return;
    const target = this.dp_copyForm.value;
    this.copying = true;
    try {
      await this.service.copyCategories(target.format('MMYYYY'));
      await this.service.addNextMonthYear(target.format('MM/YYYY'));
      this.dialogRef.close();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Unable to copy categories.');
    } finally {
      this.copying = false;
    }
  }

  onNoClick(): void {
    this.dialogRef.close();
  }
}
