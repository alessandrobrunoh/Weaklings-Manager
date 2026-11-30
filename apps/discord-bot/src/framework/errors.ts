import { randomBytes } from 'node:crypto';
import {
  ACCOUNT_BLOCKED_CODE,
  ApiError,
  MODULE_UNAVAILABLE_CODE,
  PERMISSION_DENIED_CODE,
  TIMEOUT_CODE,
} from '../api/client.js';
import type { CopyKey } from '../copy/index.js';
import type { Kit } from '../ui/kit.js';
import type { UiMessage } from '../ui/message.js';
import { AccessDeniedError, type AccessDecision } from './access.js';

/** A short id like `7F3A-21`, shown to the member and written with the log line. */
export function correlationId(): string {
  const hex = randomBytes(3).toString('hex').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

function permissionList(permissions: readonly string[]): string {
  return permissions.map((p) => `\`${p}\``).join(', ');
}

/** The "missing permission" notice: what is needed, never the backend's text. */
export function deniedNotice(
  ui: Kit,
  decision: Extract<AccessDecision, { allowed: false }>,
  titleKey?: CopyKey,
): UiMessage {
  const { t } = ui;
  const [first] = decision.permissions;
  let body: string;
  if (decision.rule === 'owner_or') {
    body = decision.ownerLabel
      ? t('common.denied.ownerOr', { owner: decision.ownerLabel, permission: first ?? '' })
      : t('common.denied.ownerOrUnknown', { permission: first ?? '' });
  } else if (decision.permissions.length > 1) {
    body = t('common.denied.anyOf', { permissions: permissionList(decision.permissions) });
  } else {
    body = t('common.denied.permission', { permission: first ?? '' });
  }
  return ui.notice('denied', {
    title: t(titleKey ?? 'common.denied.title'),
    body,
    footer: t('common.denied.footer'),
  });
}

/** The member cannot see the module that owns the action (its view permission is missing). */
export function moduleDeniedNotice(ui: Kit, moduleName: string, permission: string | undefined): UiMessage {
  const { t } = ui;
  return ui.notice('denied', {
    title: t('common.denied.title'),
    body: permission
      ? t('common.denied.module', { module: moduleName, permission })
      : t('common.denied.moduleUnknown', { module: moduleName }),
    footer: t('common.denied.footer'),
  });
}

/** The module is switched off for this server. */
export function moduleOffNotice(ui: Kit, moduleName: string): UiMessage {
  const { t } = ui;
  return ui.notice('info', {
    title: t('common.moduleOff.title', { module: moduleName }),
    body: t('common.moduleOff.body'),
    icon: false,
    actions: [ui.row(ui.openOnSite('/admin/features'))],
  });
}

/** The localized module name for a catalogue key. */
export function moduleName(ui: Kit, key: string): string {
  return ui.t.lookup(`common.modules.${key}`) ?? key;
}

/**
 * Maps any failure to a notice for the member. Backend text stays in the log: the member gets
 * copy plus the correlation id.
 */
export function errorNotice(error: unknown, ui: Kit, id: string): UiMessage {
  const { t } = ui;
  if (error instanceof AccessDeniedError) return deniedNotice(ui, error.decision);
  if (error instanceof ApiError) {
    if (error.code === PERMISSION_DENIED_CODE) {
      const anyOf = Array.isArray(error.details?.any_of)
        ? (error.details.any_of as unknown[]).filter((p): p is string => typeof p === 'string')
        : typeof error.details?.permission === 'string'
          ? [error.details.permission]
          : [];
      return deniedNotice(ui, { allowed: false, rule: 'permission', permissions: anyOf });
    }
    if (error.code === ACCOUNT_BLOCKED_CODE) {
      return ui.notice('denied', {
        title: t('common.blocked.title'),
        body: t('common.blocked.body', { brand: ui.brand }),
      });
    }
    if (error.code === MODULE_UNAVAILABLE_CODE) {
      const key = typeof error.details?.module === 'string' ? error.details.module : '';
      return moduleOffNotice(ui, moduleName(ui, key));
    }
    if (error.code === TIMEOUT_CODE || error.status === 504) {
      return ui.notice('error', {
        title: t('common.error.timeoutTitle'),
        body: t('common.error.timeoutBody'),
        footer: t('common.error.footer', { code: id }),
      });
    }
    if (error.status === 404) {
      return ui.notice('info', { title: t('common.notFound.title'), body: t('common.notFound.body') });
    }
    if (error.status === 409) {
      return ui.notice('warning', { title: t('common.conflict.title'), body: t('common.conflict.body') });
    }
    if (error.status === 400 || error.status === 422) {
      return ui.notice('warning', {
        title: t('common.invalid.title'),
        body: t('common.invalid.body'),
        footer: t('common.error.footer', { code: id }),
      });
    }
  }
  return ui.notice('error', {
    title: t('common.error.title'),
    body: t('common.error.body'),
    footer: t('common.error.footer', { code: id }),
  });
}

/** Whether a failure is worth an error-level log line (backend faults, bugs) or just info. */
export function isExpectedFailure(error: unknown): boolean {
  if (error instanceof AccessDeniedError) return true;
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}
