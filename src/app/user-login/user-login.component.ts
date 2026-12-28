import { parseMoney } from '../core/utilities';
import { AppUpdateService } from '../core/app-update.service';
import { Component, inject, OnInit } from '@angular/core';
import { AuthService } from '../core/auth.service';
import { DomSanitizer } from '@angular/platform-browser';
import { DbService } from '../core/db.service';
import { User } from 'firebase/auth';
import { SharedModule } from '../shared/shared.module';
import packageJson from '../../../package.json';

@Component({
  selector: 'app-user-login',
  standalone: true,
  imports: [SharedModule],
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
  balances;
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
        this.balances = await this.db.getBalances();
        try {
          const b = this.balances.filter((k) => k.key == 'Credit Card')[0].value;
          if (Number(b.replace(/[^0-9.-]+/g, '')) > 0) {
            this.nonZeroBalance = true;
          }
        } catch {}
      } else {
        this.image = 'assets/images/baseline_face_white_48dp.png';
      }
    });
  }

  goToLink(url: string) {
    window.open(url, '_blank');
  }
}
