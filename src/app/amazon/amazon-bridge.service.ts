import { Injectable } from '@angular/core';
import { Auth } from '@angular/fire/auth';

interface Runtime {
  sendMessage(id: string, message: unknown, callback: (response: any) => void): void;
  lastError?: { message: string };
}
@Injectable({ providedIn: 'root' })
export class AmazonBridgeService {
  constructor(private auth: Auth) {}

  get extensionId(): string {
    return localStorage.getItem('budgetapp.amazonExtensionId') || '';
  }

  private validateId(value: string) {
    if (!/^[a-p]{32}$/.test(value.trim()))
      throw new Error('Enter the 32-character ID shown for BudgetApp Amazon Collector in Chrome extensions.');
    return value.trim();
  }

  set extensionId(value: string) {
    localStorage.setItem('budgetapp.amazonExtensionId', this.validateId(value));
  }

  private send(type: string, requestId: string, extra: object = {}, extensionId = this.extensionId): Promise<any> {
    const runtime = (window as unknown as { chrome?: { runtime?: Runtime } }).chrome?.runtime;
    if (!runtime || !extensionId)
      return Promise.reject(new Error('Connect the Chrome collector first. You can also import a saved collection.'));
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('The collector did not respond. Reload the updated extension and try again.')),
        6000,
      );
      runtime.sendMessage(extensionId, { protocol: 'budgetapp-amazon-v1', type, requestId, ...extra }, (response) => {
        clearTimeout(timeout);
        if (runtime.lastError || !response?.ok || (response.requestId && response.requestId !== requestId))
          reject(new Error(response?.error || 'The collector is unavailable. Check its ID and reload the extension.'));
        else resolve(response);
      });
    });
  }

  async connect(candidate?: string): Promise<void> {
    const id = candidate === undefined ? this.extensionId : this.validateId(candidate);
    await this.send('probe', crypto.randomUUID(), {}, id);
    if (candidate !== undefined) this.extensionId = id;
  }

  async sync(
    days: number,
    signal: AbortSignal,
    progress: (message: string) => void,
  ): Promise<{ data: unknown; acknowledge: () => Promise<void> }> {
    const uid = this.auth.currentUser?.uid;
    if (!uid) throw new Error('Sign in to BudgetApp first.');
    const requestId = crypto.randomUUID();
    await this.send('start', requestId, { days });
    const deadline = Date.now() + 60 * 60 * 1000;
    while (Date.now() < deadline) {
      if (signal.aborted) throw new Error('Waiting stopped. The collector can still finish in its own tab.');
      if (this.auth.currentUser?.uid !== uid) throw new Error('Sign-in changed. Start a new sync after signing in.');
      const response = await this.send('poll', requestId);
      if (signal.aborted || this.auth.currentUser?.uid !== uid)
        throw new Error('Sync stopped or sign-in changed. Start a new sync.');
      if (response.result)
        return {
          data: response.result,
          acknowledge: async () => {
            await this.send('ack', requestId);
          },
        };
      if (response.progress)
        progress(`Collecting ${response.progress.payments} payments · ${response.progress.orders} orders…`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    throw new Error('The collector request expired. Retry Sync Amazon.');
  }
}
