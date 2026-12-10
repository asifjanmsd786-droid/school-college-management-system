import { SchoolSettingsModel } from '../models/SchoolSettings.ts';

export interface SmsDispatchResult {
  sent: boolean;
  message: string;
  status: 'Delivered' | 'Failed' | 'Skipped' | 'Simulated';
  destination_phone?: string;
  timestamp: string;
}

export const DEFAULT_PAYMENT_SETTINGS = {
  gateways: {
    jazzcash_enabled: false,
    easypaisa_enabled: false,
    raast_enabled: false,
    mode: 'Sandbox' as const,
  },
  bank_accounts: [] as Array<{ bank_name: string; account_title: string; account_number: string; iban: string; branch: string; active: boolean }>,
  wallets: [] as Array<{ provider: 'JazzCash' | 'Easypaisa' | 'Raast'; account_title: string; mobile_number: string; active: boolean }>,
  policies: {
    allow_partial: true,
    min_partial_amount: 1000,
    late_fee_amount: 300,
    late_fee_days_grace: 10,
    payment_instructions:
      'The school administration must configure and verify its official collection accounts before bank deposits can be submitted. Until then, contact the school office for payment instructions.',
  },
  sms: {
    enabled: true,
    provider: 'simulated' as const,
    template_submission:
      'Dear {parent_name}, fee payment of PKR {amount} for {student_name} ({class_name}) with Ref: {ref} has been submitted and is pending verification. - Shawan School & College',
    template_approved:
      'Dear {parent_name}, fee payment of PKR {amount} for {student_name} ({class_name}) has been verified & approved. Receipt No: {receipt_no}, Ref: {ref}. Thank you! - Shawan School & College',
    template_rejected:
      'Dear {parent_name}, your fee payment Ref: {ref} for {student_name} could not be verified. Reason: {reason}. Please contact the school accounts office. - Shawan School & College',
  },
};

const LEGACY_PLACEHOLDER_PAYMENT_INSTRUCTIONS =
  'Please deposit the fee into our official Askari Bank or Bank of Khyber account. After deposit, upload or submit the deposit slip / transaction ID via this portal. Your receipt will be verified and stamped within 24 business hours.';

export function sanitizePaymentInstructions(value: unknown): string {
  const instructions = typeof value === 'string' ? value.trim() : '';
  if (!instructions || instructions === LEGACY_PLACEHOLDER_PAYMENT_INSTRUCTIONS) {
    return DEFAULT_PAYMENT_SETTINGS.policies.payment_instructions;
  }
  return instructions;
}

const PLACEHOLDER_BANK_ACCOUNT_NUMBERS = new Set(['0142100897654', '0015002008741']);
const PLACEHOLDER_BANK_IBANS = new Set(['PK45ASCM0142100897654001', 'PK12BOKH0015002008741001']);

export function sanitizeConfiguredBankAccounts(value: unknown): Array<{
  bank_name: string;
  account_title: string;
  account_number: string;
  iban: string;
  branch: string;
  active: boolean;
}> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((account: any) => {
    if (!account || typeof account !== 'object') return [];
    const bank_name = String(account.bank_name || '').trim();
    const account_title = String(account.account_title || '').trim();
    const account_number = String(account.account_number || '').trim();
    const iban = String(account.iban || '').trim();
    const branch = String(account.branch || '').trim();
    const compactNumber = account_number.replace(/\s+/g, '');
    const compactIban = iban.replace(/\s+/g, '').toUpperCase();
    if (
      !bank_name ||
      !account_title ||
      !/^[0-9]{8,20}$/.test(compactNumber) ||
      !/^PK[0-9]{2}[A-Z0-9]{20}$/.test(compactIban) ||
      !branch ||
      PLACEHOLDER_BANK_ACCOUNT_NUMBERS.has(compactNumber) ||
      PLACEHOLDER_BANK_IBANS.has(compactIban)
    ){
      return [];
    }
    return [{ bank_name, account_title, account_number, iban: compactIban, branch, active: account.active === true }];
  });
}

export function validateBankDepositSettings(
  settings: { bank_accounts: Array<{ bank_name: string; active: boolean }> },
  bankName: unknown
): { status: 400 | 503; error: string } | null {
  const activeAccounts = settings.bank_accounts.filter(account => account.active);
  if (activeAccounts.length === 0) {
    return {
      status: 503,
      error: 'Bank deposit submissions are unavailable until the school configures an active official collection account.',
    };
  }
  const selectedBank = typeof bankName === 'string' ? bankName.trim() : '';
  if (!selectedBank) {
    return { status: 400, error: 'Select the bank used for this deposit.' };
  }
  if (
    selectedBank !== 'Other Bank / Online Transfer' &&
    !activeAccounts.some(account => account.bank_name === selectedBank)
  ) {
    return { status: 400, error: 'The selected bank is not an active school collection account.' };
  }
  return null;
}

export function enforceUnverifiedPaymentGatewaysDisabled<
  T extends {
    jazzcash_enabled: boolean;
    easypaisa_enabled: boolean;
    raast_enabled: boolean;
  },
>(
  gateways: T
): Omit<T, 'jazzcash_enabled' | 'easypaisa_enabled' | 'raast_enabled'> & {
  jazzcash_enabled: false;
  easypaisa_enabled: false;
  raast_enabled: false;
} {
  return {
    ...gateways,
    jazzcash_enabled: false,
    easypaisa_enabled: false,
    raast_enabled: false,
  };
}

export async function getPaymentSettings(): Promise<typeof DEFAULT_PAYMENT_SETTINGS> {
  try {
    const doc = await SchoolSettingsModel.findOne({ singleton_key: 'default' }).lean();
    if (doc && (doc as any).payment_settings) {
      const stored = (doc as any).payment_settings;
      return {
        gateways: enforceUnverifiedPaymentGatewaysDisabled({
          ...DEFAULT_PAYMENT_SETTINGS.gateways,
          ...(stored.gateways || {}),
        }),
        bank_accounts: sanitizeConfiguredBankAccounts(stored.bank_accounts),
        // Unverified mobile-wallet payment details are never exposed or accepted.
        wallets: [],
        policies: {
          ...DEFAULT_PAYMENT_SETTINGS.policies,
          ...(stored.policies || {}),
          payment_instructions: sanitizePaymentInstructions(stored.policies?.payment_instructions),
        },
        sms: {
          ...DEFAULT_PAYMENT_SETTINGS.sms,
          ...(stored.sms || {}),
        },
      };
    }
  } catch {
    console.warn('[smsNotificationService] Payment settings lookup unavailable.');
    throw new Error('Payment settings are temporarily unavailable.');
  }
  return DEFAULT_PAYMENT_SETTINGS;
}

export async function savePaymentSettings(newSettings: Partial<typeof DEFAULT_PAYMENT_SETTINGS>): Promise<typeof DEFAULT_PAYMENT_SETTINGS> {
  const current = await getPaymentSettings();
  const merged = {
    gateways: enforceUnverifiedPaymentGatewaysDisabled({
      ...current.gateways,
      ...(newSettings.gateways || {}),
    }),
    bank_accounts: sanitizeConfiguredBankAccounts(newSettings.bank_accounts ?? current.bank_accounts),
    wallets: [],
    policies: {
      ...current.policies,
      ...(newSettings.policies || {}),
      payment_instructions: sanitizePaymentInstructions(newSettings.policies?.payment_instructions ?? current.policies.payment_instructions),
    },
    sms: { ...current.sms, ...(newSettings.sms || {}) },
  };

  await SchoolSettingsModel.findOneAndUpdate(
    { singleton_key: 'default' },
    { $set: { payment_settings: merged } },
    { upsert: true, new: true }
  );

  return merged;
}

async function getSmsSettingsOrNull(): Promise<typeof DEFAULT_PAYMENT_SETTINGS | null> {
  try {
    return await getPaymentSettings();
  } catch {
    return null;
  }
}

export function buildSimulatedSmsResult(parentPhone: string | undefined, timestamp = new Date().toISOString()): SmsDispatchResult {
  return {
    sent: false,
    message: 'SMS provider is simulated; no SMS was sent.',
    status: 'Simulated',
    ...(parentPhone?.trim() ? { destination_phone: parentPhone.trim() } : {}),
    timestamp,
  };
}

function interpolate(template: string, vars: Record<string, string | number>): string {
  let result = template;
  for (const [key, val] of Object.entries(vars)) {
    const regex = new RegExp(`\\{${key}\\}`, 'g');
    result = result.replace(regex, String(val ?? ''));
  }
  return result;
}

export async function sendPaymentSubmissionSms(payment: {
  payment_reference: string;
  amount: number;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  class_name?: string;
}): Promise<SmsDispatchResult> {
  const settings = await getSmsSettingsOrNull();
  const timestamp = new Date().toISOString();
  if (!settings) {
    return {
      sent: false,
      message: 'Payment settings are unavailable; no SMS was sent.',
      status: 'Skipped',
      timestamp,
    };
  }

  if (!settings.sms.enabled) {
    return {
      sent: false,
      message: 'SMS notifications disabled in school settings',
      status: 'Skipped',
      destination_phone: payment.parent_phone,
      timestamp,
    };
  }

  const parentPhone = payment.parent_phone?.trim() || '';
  if (!parentPhone) {
    return {
      sent: false,
      message: 'Parent phone number not provided',
      status: 'Skipped',
      timestamp,
    };
  }

  return buildSimulatedSmsResult(parentPhone, timestamp);
}

export async function sendPaymentApprovalSms(payment: {
  payment_reference: string;
  receipt_no: string;
  amount: number;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  class_name?: string;
}): Promise<SmsDispatchResult> {
  const settings = await getSmsSettingsOrNull();
  const timestamp = new Date().toISOString();
  if (!settings) {
    return {
      sent: false,
      message: 'Payment settings are unavailable; no SMS was sent.',
      status: 'Skipped',
      timestamp,
    };
  }

  if (!settings.sms.enabled) {
    return {
      sent: false,
      message: 'SMS notifications disabled in school settings',
      status: 'Skipped',
      destination_phone: payment.parent_phone,
      timestamp,
    };
  }

  const parentPhone = payment.parent_phone?.trim() || '';
  if (!parentPhone) {
    return {
      sent: false,
      message: 'Parent phone number not provided',
      status: 'Skipped',
      timestamp,
    };
  }

  return buildSimulatedSmsResult(parentPhone, timestamp);
}

export async function sendPaymentRejectionSms(payment: {
  payment_reference: string;
  amount: number;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  class_name?: string;
}, _reason: string): Promise<SmsDispatchResult> {
  const settings = await getSmsSettingsOrNull();
  const timestamp = new Date().toISOString();
  if (!settings) {
    return {
      sent: false,
      message: 'Payment settings are unavailable; no SMS was sent.',
      status: 'Skipped',
      timestamp,
    };
  }

  if (!settings.sms.enabled) {
    return {
      sent: false,
      message: 'SMS notifications disabled in school settings',
      status: 'Skipped',
      destination_phone: payment.parent_phone,
      timestamp,
    };
  }

  const parentPhone = payment.parent_phone?.trim() || '';
  if (!parentPhone) {
    return {
      sent: false,
      message: 'Parent phone number not provided',
      status: 'Skipped',
      timestamp,
    };
  }

  return buildSimulatedSmsResult(parentPhone, timestamp);
}
).test(compactIban) ||
      PLACEHOLDER_BANK_ACCOUNT_NUMBERS.has(compactNumber) ||
      PLACEHOLDER_BANK_IBANS.has(compactIban)
    ) {
      return [];
    }
    return [{ bank_name, account_title, account_number, iban, branch, active: account.active === true }];
  });
}

export function enforceUnverifiedPaymentGatewaysDisabled<
  T extends {
    jazzcash_enabled: boolean;
    easypaisa_enabled: boolean;
    raast_enabled: boolean;
  },
>(
  gateways: T
): Omit<T, 'jazzcash_enabled' | 'easypaisa_enabled' | 'raast_enabled'> & {
  jazzcash_enabled: false;
  easypaisa_enabled: false;
  raast_enabled: false;
} {
  return {
    ...gateways,
    jazzcash_enabled: false,
    easypaisa_enabled: false,
    raast_enabled: false,
  };
}

export async function getPaymentSettings(): Promise<typeof DEFAULT_PAYMENT_SETTINGS> {
  try {
    const doc = await SchoolSettingsModel.findOne({ singleton_key: 'default' }).lean();
    if (doc && (doc as any).payment_settings) {
      const stored = (doc as any).payment_settings;
      return {
        gateways: enforceUnverifiedPaymentGatewaysDisabled({
          ...DEFAULT_PAYMENT_SETTINGS.gateways,
          ...(stored.gateways || {}),
        }),
        bank_accounts: sanitizeConfiguredBankAccounts(stored.bank_accounts),
        // Unverified mobile-wallet payment details are never exposed or accepted.
        wallets: [],
        policies: {
          ...DEFAULT_PAYMENT_SETTINGS.policies,
          ...(stored.policies || {}),
          payment_instructions: sanitizePaymentInstructions(stored.policies?.payment_instructions),
        },
        sms: {
          ...DEFAULT_PAYMENT_SETTINGS.sms,
          ...(stored.sms || {}),
        },
      };
    }
  } catch {
    console.warn('[smsNotificationService] Payment settings lookup unavailable.');
    throw new Error('Payment settings are temporarily unavailable.');
  }
  return DEFAULT_PAYMENT_SETTINGS;
}

export async function savePaymentSettings(newSettings: Partial<typeof DEFAULT_PAYMENT_SETTINGS>): Promise<typeof DEFAULT_PAYMENT_SETTINGS> {
  const current = await getPaymentSettings();
  const merged = {
    gateways: enforceUnverifiedPaymentGatewaysDisabled({
      ...current.gateways,
      ...(newSettings.gateways || {}),
    }),
    bank_accounts: sanitizeConfiguredBankAccounts(newSettings.bank_accounts ?? current.bank_accounts),
    wallets: [],
    policies: {
      ...current.policies,
      ...(newSettings.policies || {}),
      payment_instructions: sanitizePaymentInstructions(newSettings.policies?.payment_instructions ?? current.policies.payment_instructions),
    },
    sms: { ...current.sms, ...(newSettings.sms || {}) },
  };

  await SchoolSettingsModel.findOneAndUpdate(
    { singleton_key: 'default' },
    { $set: { payment_settings: merged } },
    { upsert: true, new: true }
  );

  return merged;
}

async function getSmsSettingsOrNull(): Promise<typeof DEFAULT_PAYMENT_SETTINGS | null> {
  try {
    return await getPaymentSettings();
  } catch {
    return null;
  }
}

export function buildSimulatedSmsResult(parentPhone: string | undefined, timestamp = new Date().toISOString()): SmsDispatchResult {
  return {
    sent: false,
    message: 'SMS provider is simulated; no SMS was sent.',
    status: 'Simulated',
    ...(parentPhone?.trim() ? { destination_phone: parentPhone.trim() } : {}),
    timestamp,
  };
}

function interpolate(template: string, vars: Record<string, string | number>): string {
  let result = template;
  for (const [key, val] of Object.entries(vars)) {
    const regex = new RegExp(`\\{${key}\\}`, 'g');
    result = result.replace(regex, String(val ?? ''));
  }
  return result;
}

export async function sendPaymentSubmissionSms(payment: {
  payment_reference: string;
  amount: number;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  class_name?: string;
}): Promise<SmsDispatchResult> {
  const settings = await getSmsSettingsOrNull();
  const timestamp = new Date().toISOString();
  if (!settings) {
    return {
      sent: false,
      message: 'Payment settings are unavailable; no SMS was sent.',
      status: 'Skipped',
      timestamp,
    };
  }

  if (!settings.sms.enabled) {
    return {
      sent: false,
      message: 'SMS notifications disabled in school settings',
      status: 'Skipped',
      destination_phone: payment.parent_phone,
      timestamp,
    };
  }

  const parentPhone = payment.parent_phone?.trim() || '';
  if (!parentPhone) {
    return {
      sent: false,
      message: 'Parent phone number not provided',
      status: 'Skipped',
      timestamp,
    };
  }

  return buildSimulatedSmsResult(parentPhone, timestamp);
}

export async function sendPaymentApprovalSms(payment: {
  payment_reference: string;
  receipt_no: string;
  amount: number;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  class_name?: string;
}): Promise<SmsDispatchResult> {
  const settings = await getSmsSettingsOrNull();
  const timestamp = new Date().toISOString();
  if (!settings) {
    return {
      sent: false,
      message: 'Payment settings are unavailable; no SMS was sent.',
      status: 'Skipped',
      timestamp,
    };
  }

  if (!settings.sms.enabled) {
    return {
      sent: false,
      message: 'SMS notifications disabled in school settings',
      status: 'Skipped',
      destination_phone: payment.parent_phone,
      timestamp,
    };
  }

  const parentPhone = payment.parent_phone?.trim() || '';
  if (!parentPhone) {
    return {
      sent: false,
      message: 'Parent phone number not provided',
      status: 'Skipped',
      timestamp,
    };
  }

  return buildSimulatedSmsResult(parentPhone, timestamp);
}

export async function sendPaymentRejectionSms(payment: {
  payment_reference: string;
  amount: number;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  class_name?: string;
}, _reason: string): Promise<SmsDispatchResult> {
  const settings = await getSmsSettingsOrNull();
  const timestamp = new Date().toISOString();
  if (!settings) {
    return {
      sent: false,
      message: 'Payment settings are unavailable; no SMS was sent.',
      status: 'Skipped',
      timestamp,
    };
  }

  if (!settings.sms.enabled) {
    return {
      sent: false,
      message: 'SMS notifications disabled in school settings',
      status: 'Skipped',
      destination_phone: payment.parent_phone,
      timestamp,
    };
  }

  const parentPhone = payment.parent_phone?.trim() || '';
  if (!parentPhone) {
    return {
      sent: false,
      message: 'Parent phone number not provided',
      status: 'Skipped',
      timestamp,
    };
  }

  return buildSimulatedSmsResult(parentPhone, timestamp);
}
