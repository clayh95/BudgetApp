import { inject } from '@angular/core';
import { EditorDrawerService } from './section-drawer/editor-drawer.service';
import { Routes } from '@angular/router';
import { CsvImportComponent } from './csv-import/csv-import.component';
import { TransactionTableComponent } from './transaction-table/transaction-table.component';
import { EditCategoriesComponent } from './edit-categories/edit-categories.component';
import { SummaryComponent } from './summary/summary.component';

import { AmazonComponent } from './amazon/amazon.component';

export const routes: Routes = [
  { path: '', redirectTo: 'summary', pathMatch: 'full' },
  {
    path: 'transactions',
    title: 'Transactions',
    component: TransactionTableComponent,
    canDeactivate: [() => inject(EditorDrawerService).requestClose()],
  },
  {
    path: 'amazon',
    title: 'Amazon purchases',
    component: AmazonComponent,
    canDeactivate: [() => inject(EditorDrawerService).requestClose()],
  },
  {
    path: 'import-history',
    title: 'Import History',
    loadComponent: () => import('./import-history/import-history.component').then(m => m.ImportHistoryComponent),
  },
  { path: 'csv', title: 'Import CSV', component: CsvImportComponent },
  {
    path: 'categories',
    title: 'Categories',
    component: EditCategoriesComponent,
    canDeactivate: [() => inject(EditorDrawerService).requestClose()],
  },
  {
    path: 'settings',
    title: 'Settings',
    loadComponent: () => import('./settings/settings.component').then(m => m.SettingsComponent),
    canDeactivate: [() => inject(EditorDrawerService).requestClose()],
  },
  {
    path: 'reports',
    title: 'Trends',
    loadComponent: () => import('./reports/reports.component').then(m => m.ReportsComponent),
  },
  {
    path: 'summary',
    title: 'Summary',
    component: SummaryComponent,
    canDeactivate: [(component: SummaryComponent) => component.canDeactivate()],
  },
];
