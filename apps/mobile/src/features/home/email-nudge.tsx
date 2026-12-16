import { router } from 'expo-router';
import { ChevronRight, MailWarning } from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import { Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { makeStyles, useTheme } from '@/theme';

/**
 * No confirmed email on the account (Apple's "Hide my email"): invites sent to their real address
 * can't find them. Shown on Join until they add one. Asked, never forced (Apple's rule).
 */
export function EmailNudge() {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push('/edit-profile')} style={({ pressed }) => [styles.card, pressed && { opacity: 0.8 }]}>
      <MailWarning size={20} color={colors.notice} />
      <View style={styles.flex}>
        <Text variant="bodyStrong">Add your email</Text>
        <Text variant="caption" color="muted">
          Hosts and photographers invite people by email. Add yours so their invites reach you here.
        </Text>
      </View>
      <ChevronRight size={16} color={colors.subtle} />
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  card: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: colors.noticeBg, borderWidth: 1.5, borderColor: colors.notice },
  flex: { flex: 1, gap: 2 },
}));
