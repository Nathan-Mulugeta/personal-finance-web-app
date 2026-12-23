import { Capacitor, registerPlugin } from '@capacitor/core';

export const FinanceSms = registerPlugin('FinanceSms');
export const ADD_MERCHANT_RULE_ACTION = 'com.nathan.personalfinance.action.ADD_MERCHANT_RULE';
export const ADD_TRANSFER_RULE_ACTION = 'com.nathan.personalfinance.action.ADD_TRANSFER_RULE';

export function isAndroidNativeApp() {
  return Capacitor.getPlatform() === 'android';
}

export async function showNativeKeyboard() {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.showKeyboard();
}

export async function getSmsPermissionStatus() {
  if (!isAndroidNativeApp()) return { sms: false, notifications: false };
  return FinanceSms.getPermissionStatus();
}

export async function requestSmsPermissions() {
  if (!isAndroidNativeApp()) return { sms: false, notifications: false };
  return FinanceSms.requestPermissions();
}

export async function resurfacePendingSmsNotifications() {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.resurfacePending();
}

export async function setNativeMerchantCategoryRules(rules) {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.setMerchantCategoryRules({ rules: rules || [] });
}

export async function setNativeTransferRules(rules) {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.setTransferRules({ rules: rules || [] });
}

export async function setNativeSmsCategorySuggestions(categories, customSelection = false) {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.setSmsCategorySuggestions({
    categories: categories || [],
    customSelection,
  });
}

export async function categorizePendingSms(smsId, categoryId, merchant = '') {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.categorizePendingSms({ smsId, categoryId, merchant });
}

export async function applyTransferRuleToPendingSms(smsId, destinationAccountId, matchText = '') {
  if (!isAndroidNativeApp()) return;
  return FinanceSms.applyTransferRuleToPendingSms({ smsId, destinationAccountId, matchText });
}

export async function getLatestBankBalances() {
  if (!isAndroidNativeApp()) return [];
  const result = await FinanceSms.getLatestBalances();
  return Array.isArray(result?.snapshots) ? result.snapshots : [];
}

export async function getDeviceReconciliationState() {
  if (!isAndroidNativeApp()) return { lastCheck: null, lastNotifiedDay: '' }
  const result = await FinanceSms.getReconciliationState()
  return result?.state || { lastCheck: null, lastNotifiedDay: '' }
}

export async function getCompletedSmsTransactions() {
  if (!isAndroidNativeApp()) return []
  const result = await FinanceSms.getCompletedSmsTransactions()
  return Array.isArray(result?.transactions) ? result.transactions : []
}

export async function getNativeSessionContext() {
  if (!isAndroidNativeApp()) return null;
  const result = await FinanceSms.getSessionContext();
  return result?.session || null;
}

export async function refreshNativeSessionIfNeeded() {
  if (!isAndroidNativeApp()) return null;
  const result = await FinanceSms.refreshSessionIfNeeded();
  return result?.session || null;
}

export async function acknowledgeCompletedSmsTransactions(transactionIds) {
  if (!isAndroidNativeApp() || !transactionIds?.length) return
  return FinanceSms.acknowledgeCompletedSmsTransactions({ transactionIds })
}

export async function saveDeviceReconciliationCheck(lastCheck) {
  if (!isAndroidNativeApp()) return { lastCheck, lastNotifiedDay: '' }
  const result = await FinanceSms.saveReconciliationCheck({ lastCheck })
  return result?.state || { lastCheck, lastNotifiedDay: '' }
}
