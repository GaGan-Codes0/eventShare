import { emailCodeSchema, updateProfileSchema, verifyEmailSchema, type User } from '@eventshare/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { ChevronLeft, MailCheck } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { toast } from '@/components/toast';
import { Button, LoadingState, Text, TextField } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { useMe, useSendEmailCode, useUpdateProfile, useVerifyEmail } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

/** The name we use until someone tells us theirs (the server's placeholder). */
const UNNAMED = 'Guest';

/**
 * Your name and email, from Account. Also shown right after a sign-in that didn't give us them
 * (Apple's "Hide my email", or no name). An email is asked for strongly, since hosts invite people
 * by email, and confirmed with a 6-digit code; but Not now is always there: Apple doesn't allow
 * making people hand over what they chose to hide.
 */
export default function EditProfile() {
  const me = useMe();
  if (!me.data) return <LoadingState />;
  return <Form me={me.data} />;
}

function Form({ me }: { me: User }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  // Right after sign-in (?first=1): no back arrow, a Not now button, and both lead into the app.
  const first = useLocalSearchParams<{ first?: string }>().first === '1';
  const leave = () => (first ? router.replace('/') : router.back());
  const update = useUpdateProfile();
  const sendCode = useSendEmailCode();
  const verify = useVerifyEmail();
  const [name, setName] = useState(me.name === UNNAMED ? '' : me.name);
  const [email, setEmail] = useState(me.email ?? '');
  const [code, setCode] = useState('');
  // The email a code went to: the code field shows until it's confirmed.
  const [codeFor, setCodeFor] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ name?: string; email?: string; code?: string }>({});
  const askEmail = me.emailHidden;
  const confirmed = !me.needsEmail ? (me.email ?? '').toLowerCase() : null;
  const busy = update.isPending || sendCode.isPending || verify.isPending;

  function saveName(then: () => void) {
    const parsed = updateProfileSchema.safeParse({ name });
    if (!parsed.success) return setErrors({ name: parsed.error.flatten().fieldErrors.name?.[0] });
    update.mutate(parsed.data, { onSuccess: then, onError: (e) => toast(e.message) });
  }

  /** Save: the name, and (when the email is new) a code to it first. */
  function save() {
    setErrors({});
    if (!updateProfileSchema.safeParse({ name }).success) return saveName(() => undefined);
    const typed = email.trim().toLowerCase();
    if (!askEmail || (typed && typed === confirmed)) return saveName(() => done('Saved'));
    if (!typed) return setErrors({ email: first ? 'Add your email, or tap Not now' : 'Add your email' });
    const parsed = emailCodeSchema.safeParse({ email: typed });
    if (!parsed.success) return setErrors({ email: parsed.error.flatten().fieldErrors.email?.[0] });
    sendCode.mutate(parsed.data.email, {
      onSuccess: () => {
        setCodeFor(parsed.data.email);
        setCode('');
      },
      onError: (e) => setErrors({ email: e.message }),
    });
  }

  function confirm() {
    if (!codeFor) return;
    const parsed = verifyEmailSchema.safeParse({ email: codeFor, code });
    if (!parsed.success) return setErrors({ code: parsed.error.flatten().fieldErrors.code?.[0] });
    verify.mutate(parsed.data, {
      onSuccess: () => saveName(() => done('Email confirmed')),
      onError: (e) => setErrors({ code: e.message }),
    });
  }

  function done(message: string) {
    toast(message);
    leave();
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <FocusStatusBar style="dark" />
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + space.xl }]} keyboardShouldPersistTaps="handled">
        {!first && (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} onPress={() => router.back()} style={styles.back}>
            <ChevronLeft size={22} color={colors.ink} />
          </Pressable>
        )}
        <View style={styles.heading}>
          <Text variant="eyebrow">Your profile</Text>
          <Text variant="h1">{first && me.needsEmail ? 'Add your email.' : 'Edit profile.'}</Text>
          <Text variant="caption" color="muted">
            {askEmail
              ? 'Hosts invite people by email. Add the one they know you by, so their invites reach you here. We’ll send a code to confirm it. You still sign in with Apple.'
              : 'Your name appears on the photos you share and to the hosts of the events you join.'}
          </Text>
        </View>

        <View style={styles.fields}>
          <TextField
            label="Your name"
            value={name}
            onChangeText={setName}
            placeholder="e.g. Asha Rao"
            autoCapitalize="words"
            autoComplete="name"
            textContentType="name"
            returnKeyType="next"
            maxLength={80}
            error={errors.name}
          />
          {askEmail ? (
            <TextField
              label="Email"
              value={email}
              onChangeText={(t) => {
                setEmail(t);
                if (codeFor) setCodeFor(null);
              }}
              placeholder="you@example.com"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              returnKeyType="done"
              onSubmitEditing={save}
              editable={!codeFor}
              error={errors.email}
              hint={
                confirmed && email.trim().toLowerCase() === confirmed
                  ? 'Confirmed. Invites sent to it find you here. Only hosts of events you join can see it.'
                  : 'Only hosts of events you join can see it.'
              }
            />
          ) : (
            <TextField label="Email" value={me.email ?? ''} editable={false} hint="The email you sign in with. Invites sent to it find you here." style={styles.readOnly} />
          )}
          {codeFor && (
            <View style={styles.codeBox}>
              <View style={styles.codeNote}>
                <MailCheck size={18} color={colors.primaryText} />
                <Text variant="caption" style={styles.flex}>
                  We sent a 6-digit code to <Text variant="caption" style={styles.strong}>{codeFor}</Text>. It works for 15 minutes.
                </Text>
              </View>
              <TextField
                label="Code from the email"
                value={code}
                onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                returnKeyType="done"
                onSubmitEditing={confirm}
                maxLength={6}
                error={errors.code}
              />
              <View style={styles.codeLinks}>
                <Pressable accessibilityRole="button" hitSlop={8} disabled={busy} onPress={save}>
                  <Text variant="label" color="accent">
                    Send a new code
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setCodeFor(null)}>
                  <Text variant="label" color="accent">
                    Use another email
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>

        <View style={styles.actions}>
          {codeFor ? (
            <Button label="Confirm email" fullWidth loading={verify.isPending || update.isPending} disabled={code.length !== 6} onPress={confirm} />
          ) : (
            <Button
              label={askEmail && email.trim().toLowerCase() !== (confirmed ?? '') && (email.trim() || me.needsEmail) ? 'Send code' : 'Save'}
              fullWidth
              loading={busy}
              onPress={save}
            />
          )}
          {first && <Button label="Not now" variant="ghost" fullWidth onPress={leave} />}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: screenPadding, gap: space.xl },
  back: { width: 40, height: 40, justifyContent: 'center' },
  heading: { gap: space.sm, marginTop: space.lg },
  fields: { gap: space.lg },
  readOnly: { color: colors.muted },
  actions: { gap: space.sm },
  codeBox: { gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  codeNote: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  codeLinks: { flexDirection: 'row', justifyContent: 'space-between' },
  flex: { flex: 1 },
  strong: { fontFamily: fonts.sansSemiBold },
}));
