import { PLANS, type PlanId } from '@eventshare/shared';
import Constants from 'expo-constants';
import { Alert, Linking } from 'react-native';

import { SUPPORT_EMAIL } from '@/constants/links';

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const moveName = (p: { from: PlanId; plan: PlanId }) => (p.from === 'free' ? PLANS[p.plan].name : `${PLANS[p.from].name} → ${PLANS[p.plan].name}`);

/** A mail to support with the payment's details filled in, so nothing has to be looked up. */
export function writeToUs(account: string, lines: string[]) {
  const version = Constants.expoConfig?.version ?? '';
  const build = Constants.expoConfig?.ios?.buildNumber ?? '';
  const body = ['Hi Klickers,', '', 'Something went wrong with a payment:', '', '', '---', `Account: ${account}`, ...lines, `App: ${version} (${build})`].join('\n');
  void Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Help with a payment')}&body=${encodeURIComponent(body)}`).catch(() =>
    Alert.alert('Write to us', `Email ${SUPPORT_EMAIL} and we’ll sort it out.`),
  );
}
