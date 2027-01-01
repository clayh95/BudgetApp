import { Component, inject, Input, output, TemplateRef, ViewChild } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { ConfirmModalComponent } from '../confirm-modal/confirm-modal.component';
import { ConfirmModalButtons } from '../core/dataTypes';
import { DbService } from '../core/db.service';
import { IVendorLogoRule } from '../core/utilities';
import { VendorDraft } from '../section-drawer/editor-drawer.service';
import { SharedModule } from '../shared/shared.module';

const key = (name: string) => name.trim().toLowerCase();

@Component({
  selector: 'app-vendor-editor',
  imports: [SharedModule],
  templateUrl: './vendor-editor.component.html',
  styles: [
    `
      .fields {
        display: grid;
        gap: 16px;
      }
      .logo {
        display: flex;
        gap: 12px;
        align-items: center;
      }
      mat-form-field {
        min-width: 0;
        flex: 1;
      }
      img {
        object-fit: contain;
      }
      [role='alert'] {
        color: var(--mat-sys-error, #b3261e);
        margin: 0;
      }
    `,
  ],
})
export class VendorEditorComponent {
  private db = inject(DbService);

  private dialog = inject(MatDialog);

  @ViewChild('actions', { static: true }) actionsTemplate: TemplateRef<unknown>;

  readonly saved = output<void>();

  original: VendorDraft;

  rule: IVendorLogoRule;

  saving = false;

  error = '';

  readonly matcher = { isErrorState: () => !!this.rule.pattern.trim() && !this.validPattern };

  @Input({ required: true }) set draft(value: VendorDraft) {
    this.original = value;
    this.rule = value.mapping ? { ...value.mapping } : { vendorName: '', pattern: '', logoUrl: '' };
    this.error = '';
  }

  get dirty() {
    const previous = this.original.mapping;
    return (
      this.rule.vendorName !== (previous?.vendorName ?? '') ||
      this.rule.pattern !== (previous?.pattern ?? '') ||
      this.rule.logoUrl !== (previous?.logoUrl ?? '')
    );
  }

  get validPattern() {
    if (!this.rule.pattern.trim()) return false;
    try {
      new RegExp(this.rule.pattern.trim(), 'i');
      return true;
    } catch {
      return false;
    }
  }

  get canSave() {
    return (
      !this.saving && this.dirty && !!this.rule.vendorName.trim() && !!this.rule.logoUrl.trim() && this.validPattern
    );
  }

  async remove() {
    const ref = this.dialog.open(ConfirmModalComponent, {
      width: '400px',
      maxWidth: '90vw',
      disableClose: true,
      data: {
        title: 'Delete vendor mapping?',
        message: `Delete the mapping for ${this.original.mapping.vendorName} for all users?`,
        buttons: [ConfirmModalButtons.yes, ConfirmModalButtons.no],
        matIconName: 'delete',
      },
    });
    if (await firstValueFrom(ref.afterClosed())) await this.persist(true);
  }

  async persist(remove = false) {
    if (this.saving || (!remove && !this.canSave)) return;
    const { mapping, index } = this.original;
    const rules = [...this.db.vendorMappings.value];
    const current = rules[index];
    if (
      mapping &&
      (current?.vendorName !== mapping.vendorName ||
        current.pattern !== mapping.pattern ||
        current.logoUrl !== mapping.logoUrl)
    ) {
      this.error = 'This mapping changed. Reopen the vendor to edit the latest version.';
      return;
    }
    const next = {
      vendorName: this.rule.vendorName.trim(),
      pattern: this.rule.pattern.trim(),
      logoUrl: this.rule.logoUrl.trim(),
    };
    const nextKey = key(next.vendorName);
    if (remove) {
      rules.splice(index, 1);
    } else if (
      rules.some((r, i) => i !== index && key(r.vendorName) === nextKey && key(r.pattern) === key(next.pattern))
    ) {
      this.error = 'A mapping with this vendor name and pattern already exists.';
      return;
    } else if (mapping) {
      rules[index] = next;
    } else {
      rules.unshift(next);
    }

    this.error = '';
    this.saving = true;
    try {
      await this.db.saveVendorMappings(rules);
      this.saved.emit();
    } catch {
      this.error = 'Could not save the mapping. Check your connection and try again.';
    } finally {
      this.saving = false;
    }
  }
}
