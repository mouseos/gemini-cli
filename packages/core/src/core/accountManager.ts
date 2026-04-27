/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { AuthType } from './contentGenerator.js';
import {
  saveApiKeyForAccount,
  deleteApiKeyForAccount,
  loadApiKey,
  loadApiKeyForAccount,
} from './apiKeyCredentialStorage.js';
import { OAuthCredentialStorage } from '../code_assist/oauth-credential-storage.js';
import { debugLogger } from '../utils/debugLogger.js';

/**
 * Represents a registered account (API key or Google OAuth).
 * Metadata is stored in settings.json; secrets are in HybridTokenStorage.
 */
export interface Account {
  /** Unique identifier, also used as serverName in HybridTokenStorage */
  id: string;
  /** User-friendly label */
  label?: string;
  /** Email address associated with this account (for display) */
  email?: string;
  /** Authentication type for this account */
  authType: AuthType;
  /** Priority (lower = higher priority, tried first) */
  priority: number;
  /** Timestamp when the account was created */
  createdAt: number;
}

export interface AccountRegistry {
  accounts: Account[];
}

/** Options for adding a new account */
export interface AddAccountOptions {
  label?: string;
  email?: string;
  priority?: number;
  apiKey?: string;
}

/** Callbacks for persisting the account registry to settings */
export interface AccountManagerCallbacks {
  loadRegistry(): AccountRegistry;
  saveRegistry(registry: AccountRegistry): void;
}

/**
 * Manages multiple authentication accounts with priority-based fallback.
 *
 * Accounts are ordered by priority (lower = higher priority).
 * On rate limit, the system falls back to the next priority account
 * before falling back to a lesser model.
 */
export class AccountManager {
  private registry: AccountRegistry;
  private readonly callbacks: AccountManagerCallbacks;

  /** Tracks which account+model combos are exhausted in the current turn */
  private exhaustedSet = new Set<string>();

  /** Currently active account ID */
  private _activeAccountId: string | undefined;

  /** Flag: next authentication should be registered as a new account */
  private _pendingAdd = false;

  constructor(callbacks: AccountManagerCallbacks) {
    this.callbacks = callbacks;
    this.registry = callbacks.loadRegistry();
  }

  // ── CRUD ──────────────────────────────────────────────────────────

  async addAccount(
    authType: AuthType,
    options: AddAccountOptions = {},
  ): Promise<Account> {
    // ── Deduplication ──
    // For OAuth: check by email
    if (options.email) {
      const existing = this.registry.accounts.find(
        (a) => a.email === options.email,
      );
      if (existing) {
        debugLogger.log(
          `Account with email ${options.email} already exists: ${existing.id}`,
        );
        return existing;
      }
    }
    // For API key: check by key value
    if (authType === AuthType.USE_GEMINI && options.apiKey) {
      for (const a of this.registry.accounts) {
        if (a.authType !== AuthType.USE_GEMINI) continue;
        const storedKey = await loadApiKeyForAccount(a.id);
        if (storedKey === options.apiKey) {
          debugLogger.log(
            `Account with same API key already exists: ${a.id}`,
          );
          return a;
        }
      }
    }

    const id = this.generateAccountId();
    const priority =
      options.priority ?? this.getMaxPriority() + 1;

    const account: Account = {
      id,
      label: options.label,
      email: options.email,
      authType,
      priority,
      createdAt: Date.now(),
    };

    // Store API key if provided
    if (authType === AuthType.USE_GEMINI && options.apiKey) {
      await saveApiKeyForAccount(id, options.apiKey);
    }

    this.registry.accounts.push(account);
    this.persistRegistry();

    debugLogger.log(
      `Account added: ${id} (${authType}, priority=${priority})`,
    );
    return account;
  }

  async removeAccount(idOrLabel: string): Promise<boolean> {
    const account = this.findAccount(idOrLabel);
    if (!account) return false;

    // Remove credentials from storage
    if (account.authType === AuthType.USE_GEMINI) {
      await deleteApiKeyForAccount(account.id);
    } else if (account.authType === AuthType.LOGIN_WITH_GOOGLE) {
      await OAuthCredentialStorage.clearCredentialsForAccount(account.id);
    }

    this.registry.accounts = this.registry.accounts.filter(
      (a) => a.id !== account.id,
    );
    this.persistRegistry();

    // If we removed the active account, switch to the highest priority one
    if (this._activeAccountId === account.id) {
      const sorted = this.getAccountsByPriority();
      this._activeAccountId = sorted[0]?.id;
    }

    debugLogger.log(`Account removed: ${account.id}`);
    return true;
  }

  listAccounts(): Account[] {
    return [...this.registry.accounts];
  }

  setAccountPriority(idOrLabel: string, priority: number): boolean {
    const account = this.findAccount(idOrLabel);
    if (!account) return false;

    account.priority = priority;
    this.persistRegistry();
    return true;
  }

  // ── Account Lookup ────────────────────────────────────────────────

  getAccountsByPriority(): Account[] {
    return [...this.registry.accounts].sort(
      (a, b) => a.priority - b.priority,
    );
  }

  getAccount(id: string): Account | undefined {
    return this.registry.accounts.find((a) => a.id === id);
  }

  findAccount(idOrLabel: string): Account | undefined {
    return this.registry.accounts.find(
      (a) => a.id === idOrLabel || a.label === idOrLabel,
    );
  }

  hasMultipleAccounts(): boolean {
    return this.registry.accounts.length > 1;
  }

  // ── Active Account ────────────────────────────────────────────────

  getActiveAccountId(): string | undefined {
    return this._activeAccountId;
  }

  setActiveAccountId(id: string): void {
    this._activeAccountId = id;
  }

  getActiveAccount(): Account | undefined {
    if (!this._activeAccountId) return undefined;
    return this.getAccount(this._activeAccountId);
  }

  // ── Fallback / Exhaustion Tracking ────────────────────────────────

  /**
   * Returns the next account to try after the current one is exhausted
   * for the given model. Skips already-exhausted accounts.
   */
  getNextAccount(
    currentAccountId: string,
    model?: string,
  ): Account | undefined {
    const sorted = this.getAccountsByPriority();
    const currentIndex = sorted.findIndex((a) => a.id === currentAccountId);

    // Look for the next non-exhausted account after the current one
    for (let i = currentIndex + 1; i < sorted.length; i++) {
      const candidate = sorted[i]!;
      if (!this.isExhausted(candidate.id, model)) {
        return candidate;
      }
    }

    return undefined;
  }

  /**
   * Mark an account as exhausted for a specific model (or globally if no model).
   */
  markAccountExhausted(accountId: string, model?: string): void {
    const key = model ? `${accountId}:${model}` : accountId;
    this.exhaustedSet.add(key);
    debugLogger.log(`Account exhausted: ${key}`);
  }

  /**
   * Check if an account is exhausted for a specific model.
   */
  isExhausted(accountId: string, model?: string): boolean {
    if (this.exhaustedSet.has(accountId)) return true;
    if (model && this.exhaustedSet.has(`${accountId}:${model}`)) return true;
    return false;
  }

  /**
   * Reset exhaustion state. Should be called at the start of each turn.
   */
  resetExhaustedAccounts(): void {
    this.exhaustedSet.clear();
  }

  // ── Migration ─────────────────────────────────────────────────────

  /**
   * Migrate from legacy single-key/OAuth storage to multi-account.
   * Called once during initialization.
   */
  async migrateFromLegacy(currentAuthType?: AuthType): Promise<void> {
    if (this.registry.accounts.length > 0) {
      // Already migrated or accounts exist
      // Set active to highest priority
      if (!this._activeAccountId) {
        const sorted = this.getAccountsByPriority();
        this._activeAccountId = sorted[0]?.id;
      }
      return;
    }

    debugLogger.log('Migrating legacy credentials to multi-account...');

    if (
      currentAuthType === AuthType.USE_GEMINI ||
      currentAuthType === undefined
    ) {
      // Check for legacy API key
      const legacyKey = await loadApiKey();
      if (legacyKey) {
        const account: Account = {
          id: 'account-1',
          label: 'default',
          authType: AuthType.USE_GEMINI,
          priority: 1,
          createdAt: Date.now(),
        };
        // Save under new account ID
        await saveApiKeyForAccount('account-1', legacyKey);
        this.registry.accounts.push(account);
        this._activeAccountId = 'account-1';
        debugLogger.log('Migrated legacy API key to account-1');
      }
    }

    if (
      currentAuthType === AuthType.LOGIN_WITH_GOOGLE ||
      currentAuthType === undefined
    ) {
      // Check for legacy OAuth credentials
      const legacyCreds = await OAuthCredentialStorage.loadCredentials();
      if (legacyCreds) {
        const id =
          this.registry.accounts.length > 0 ? 'account-2' : 'account-1';
        const account: Account = {
          id,
          label: 'default-google',
          authType: AuthType.LOGIN_WITH_GOOGLE,
          priority: this.registry.accounts.length + 1,
          createdAt: Date.now(),
        };
        // Save OAuth creds under new account ID
        await OAuthCredentialStorage.saveCredentialsForAccount(
          id,
          legacyCreds,
        );
        this.registry.accounts.push(account);
        if (!this._activeAccountId) {
          this._activeAccountId = id;
        }
        debugLogger.log(`Migrated legacy OAuth credentials to ${id}`);
      }
    }

    if (this.registry.accounts.length > 0) {
      this.persistRegistry();
    }
  }

  // ── Internal Helpers ──────────────────────────────────────────────

  private generateAccountId(): string {
    const existing = this.registry.accounts.map((a) => a.id);
    let counter = 1;
    while (existing.includes(`account-${counter}`)) {
      counter++;
    }
    return `account-${counter}`;
  }

  private getMaxPriority(): number {
    if (this.registry.accounts.length === 0) return 0;
    return Math.max(...this.registry.accounts.map((a) => a.priority));
  }

  private persistRegistry(): void {
    this.callbacks.saveRegistry({ ...this.registry });
  }

  /** Reload registry from settings (e.g., after external changes) */
  reload(): void {
    this.registry = this.callbacks.loadRegistry();
  }

  // ── Pending Add Flag ──────────────────────────────────────────────

  /** Mark that the next successful auth should register a new account */
  setPendingAdd(value: boolean): void {
    this._pendingAdd = value;
  }

  /** Check and consume the pending-add flag */
  consumePendingAdd(): boolean {
    if (this._pendingAdd) {
      this._pendingAdd = false;
      return true;
    }
    return false;
  }

  // ── Email Resolution ──────────────────────────────────────────────

  /**
   * Fetch email for an OAuth account using stored credentials.
   * Calls Google userinfo API with the stored access token.
   */
  async fetchEmailForAccount(account: Account): Promise<string | undefined> {
    if (account.authType !== AuthType.LOGIN_WITH_GOOGLE) return undefined;

    try {
      const creds =
        await OAuthCredentialStorage.loadCredentialsForAccount(account.id);
      // Also try legacy storage for migrated accounts
      const token = creds?.access_token
        ?? (await OAuthCredentialStorage.loadCredentials())?.access_token;
      if (!token) return undefined;

      const response = await fetch(
        'https://www.googleapis.com/oauth2/v2/userinfo',
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!response.ok) return undefined;

      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const userInfo = (await response.json()) as { email?: string };
      return userInfo.email ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Fetch email for an API key account using the Gemini API.
   * Returns the masked API key prefix as identifier.
   */
  async getApiKeyIdentifier(account: Account): Promise<string | undefined> {
    if (account.authType !== AuthType.USE_GEMINI) return undefined;

    try {
      const key = await loadApiKeyForAccount(account.id);
      if (!key) return undefined;
      // Show first 8 chars + masked rest
      return key.length > 12
        ? `${key.substring(0, 8)}...${key.substring(key.length - 4)}`
        : '****';
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve display identities for all accounts.
   * Fetches emails for OAuth accounts, masks keys for API accounts.
   * Updates and persists email fields for OAuth accounts.
   */
  async resolveAllIdentities(): Promise<
    Array<Account & { displayId: string }>
  > {
    const accounts = this.getAccountsByPriority();
    let registryChanged = false;

    // Phase 1: resolve emails for all accounts
    for (const account of accounts) {
      if (!account.email && account.authType === AuthType.LOGIN_WITH_GOOGLE) {
        const email = await this.fetchEmailForAccount(account);
        if (email) {
          account.email = email;
          registryChanged = true;
        }
      }
    }

    // Phase 2: deduplicate by email (keep lowest priority = highest rank)
    const seenEmails = new Set<string>();
    const deduped: Account[] = [];
    for (const account of accounts) {
      if (account.email) {
        if (seenEmails.has(account.email)) {
          // Duplicate — remove it
          registryChanged = true;
          debugLogger.log(
            `Removing duplicate account ${account.id} (${account.email})`,
          );
          continue;
        }
        seenEmails.add(account.email);
      }
      deduped.push(account);
    }

    // Phase 3: deduplicate API keys by stored key value
    const seenKeys = new Set<string>();
    const finalAccounts: Account[] = [];
    for (const account of deduped) {
      if (account.authType === AuthType.USE_GEMINI) {
        const key = await loadApiKeyForAccount(account.id);
        if (key && seenKeys.has(key)) {
          registryChanged = true;
          debugLogger.log(`Removing duplicate API key account ${account.id}`);
          continue;
        }
        if (key) seenKeys.add(key);
      }
      finalAccounts.push(account);
    }

    if (registryChanged) {
      this.registry.accounts = finalAccounts;
      this.persistRegistry();
    }

    // Phase 4: build display results
    const results: Array<Account & { displayId: string }> = [];
    for (const account of finalAccounts) {
      let displayId = account.email || account.label || account.id;
      if (!account.email && account.authType === AuthType.USE_GEMINI) {
        const masked = await this.getApiKeyIdentifier(account);
        if (masked) displayId = masked;
      }
      results.push({ ...account, displayId });
    }

    return results;
  }
}
