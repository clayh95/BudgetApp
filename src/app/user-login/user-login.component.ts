import { parseMoney } from '../core/utilities';
import { AppUpdateService } from '../core/app-update.service';
import { Component, inject, OnInit } from '@angular/core';
import { AuthService } from '../core/auth.service';
import { DomSanitizer } from '@angular/platform-browser';
import { DbService } from '../core/db.service';
import { MatDividerModule } from '@angular/material/divider';
import { User } from 'firebase/auth';
import { SharedModule } from '../shared/shared.module';
import packageJson from '../../../package.json';

@Component({
  selector: 'app-user-login',
  standalone: true,
  imports: [SharedModule, MatDividerModule],
  templateUrl: './user-login.component.html',
  styleUrls: ['./user-login.component.scss'],
})
export class UserLoginComponent implements OnInit {
  readonly balanceAmount = parseMoney;

  constructor(
    public authService: AuthService,
    private sanitized: DomSanitizer,
    private db: DbService,
  ) {}

  user: User | null;

  image;

  balances: { key: string; value: unknown }[] = [];

  nonZeroBalance: boolean = false;

  appVersion = packageJson.version;

  readonly updates = inject(AppUpdateService);

  ngOnInit() {
    this.authService.user.subscribe(async (u) => {
      this.user = u;
      if (u) {
        this.image = u.photoURL
          ? this.sanitized.bypassSecurityTrustUrl(u.photoURL)
          : 'assets/images/baseline_face_white_48dp.png';
        this.balances = (await this.db.getBalances()).sort((a, b) =>
          a.key.localeCompare(b.key, undefined, { sensitivity: 'base', numeric: true }),
        );
        const creditCard = this.balances.find((balance) => balance.key === 'Credit Card');
        this.nonZeroBalance = (parseMoney(creditCard?.value) ?? 0) > 0;
      } else {
        this.image = 'assets/images/baseline_face_white_48dp.png';
      }
    });
  }

  goToLink(url: string) {
    window.open(url, '_blank');
  }
}
