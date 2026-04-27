/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  OpenDialogActionReturn,
  SlashCommand,
  SlashCommandActionReturn,
  LogoutActionReturn,
} from './types.js';
import { CommandKind } from './types.js';
import { clearCachedCredentialFile } from '@mouseos/gemini-cli-plus-core';
import { SettingScope } from '../../config/settings.js';

const authLoginCommand: SlashCommand = {
  name: 'signin',
  altNames: ['login'],
  description: 'Sign in or change the authentication method',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: (_context, _args): OpenDialogActionReturn => ({
    type: 'dialog',
    dialog: 'auth',
  }),
};

const authLogoutCommand: SlashCommand = {
  name: 'signout',
  altNames: ['logout'],
  description: 'Sign out and clear all cached credentials',
  kind: CommandKind.BUILT_IN,
  action: async (context, _args): Promise<LogoutActionReturn> => {
    await clearCachedCredentialFile();
    // Clear the selected auth type so user sees the auth selection menu
    context.services.settings.setValue(
      SettingScope.User,
      'security.auth.selectedType',
      undefined,
    );
    // Strip thoughts from history instead of clearing completely
    context.services.agentContext?.geminiClient.stripThoughtsFromHistory();
    // Return logout action to signal explicit state change
    return {
      type: 'logout',
    };
  },
};

// ── Multi-account subcommands ─────────────────────────────────────

const authAddAccountCommand: SlashCommand = {
  name: 'add',
  description: 'Add a new API key or Google account',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: (context, _args): OpenDialogActionReturn => {
    // Set pending-add flag so the next auth registers a new account
    const am = context.services.agentContext?.config?.getAccountManager?.();
    am?.setPendingAdd(true);
    return {
      type: 'dialog',
      dialog: 'add-account',
    };
  },
};

const authRemoveAccountCommand: SlashCommand = {
  name: 'remove',
  description: 'Remove a registered account',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (
    context,
    args,
  ): Promise<void | SlashCommandActionReturn> => {
    const idOrLabel = args?.trim();

    // If argument provided, remove directly
    if (idOrLabel) {
      const config = context.services.agentContext?.config;
      const am = config?.getAccountManager?.();
      if (!am) {
        context.ui.addItem({
          type: 'info',
          text: 'Multi-account is not initialized.',
        });
        return;
      }

      const removed = await am.removeAccount(idOrLabel);
      context.ui.addItem({
        type: 'info',
        text: removed
          ? `Account "${idOrLabel}" removed.`
          : `Account "${idOrLabel}" not found.`,
      });
      return;
    }

    // No argument: open interactive selection dialog
    return {
      type: 'dialog',
      dialog: 'remove-account',
    };
  },
};

const authListAccountsCommand: SlashCommand = {
  name: 'list',
  altNames: ['accounts'],
  description: 'List all registered accounts',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context, _args): Promise<void | SlashCommandActionReturn> => {
    const config = context.services.agentContext?.config;
    const am = config?.getAccountManager?.();
    if (!am) {
      context.ui.addItem({
        type: 'info',
        text: 'Multi-account is not initialized. Use /auth add to register accounts.',
      });
      return;
    }

    const accounts = await am.resolveAllIdentities();
    if (accounts.length === 0) {
      context.ui.addItem({
        type: 'info',
        text: 'No accounts registered. Use /auth add to register accounts.',
      });
      return;
    }

    const activeId = am.getActiveAccountId();
    const authTypeLabel = (t: string) => {
      switch (t) {
        case 'oauth-personal': return 'Google';
        case 'gemini-api-key': return 'API Key';
        case 'vertex-ai': return 'Vertex AI';
        default: return t;
      }
    };
    const lines = accounts.map((a) => {
      const active = a.id === activeId ? ' ★' : '';
      return `  ${a.priority}. ${a.displayId} (${authTypeLabel(a.authType)})${active}`;
    });

    context.ui.addItem({
      type: 'info',
      text: 'Registered accounts:\n' + lines.join('\n'),
    });
  },
};

const authSetPriorityCommand: SlashCommand = {
  name: 'priority',
  description: 'Set account priority (lower = tried first)',
  kind: CommandKind.BUILT_IN,
  action: (context, args): void | SlashCommandActionReturn => {
    const parts = args?.trim().split(/\s+/);
    if (!parts || parts.length < 2) {
      context.ui.addItem({
        type: 'info',
        text: 'Usage: /auth priority <account-id or label> <number>',
      });
      return;
    }

    const idOrLabel = parts[0]!;
    const priority = parseInt(parts[1]!, 10);
    if (isNaN(priority) || priority < 1) {
      context.ui.addItem({
        type: 'info',
        text: 'Priority must be a positive integer.',
      });
      return;
    }

    const config = context.services.agentContext?.config;
    const am = config?.getAccountManager?.();
    if (!am) {
      context.ui.addItem({
        type: 'info',
        text: 'Multi-account is not initialized.',
      });
      return;
    }

    const success = am.setAccountPriority(idOrLabel, priority);
    if (success) {
      context.ui.addItem({
        type: 'info',
        text: `Account "${idOrLabel}" priority set to ${priority}.`,
      });
    } else {
      context.ui.addItem({
        type: 'info',
        text: `Account "${idOrLabel}" not found.`,
      });
    }
  },
};

export const authCommand: SlashCommand = {
  name: 'auth',
  description: 'Manage authentication',
  kind: CommandKind.BUILT_IN,
  subCommands: [
    authLoginCommand,
    authLogoutCommand,
    authAddAccountCommand,
    authRemoveAccountCommand,
    authListAccountsCommand,
    authSetPriorityCommand,
  ],
  action: (context, args) =>
    // Default to login if no subcommand is provided
    authLoginCommand.action!(context, args),
};
