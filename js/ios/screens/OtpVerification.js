/* eslint-disable prettier/prettier */
import React, { useEffect, useState } from 'react';
import {
  NativeModules,
  DeviceEventEmitter,
  Alert,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import {
  widthPercentageToDP as wp,
  heightPercentageToDP as hp,
} from 'react-native-responsive-screen';
import i18next from 'i18next';

import {
  verifyOtp, isVerifySuccess, sendLoginOtp, failureText, needsSecondCheck,
} from '../services/signupApi';
import AdminSecondCheck from './AdminSecondCheck';

const { OnboardingModule } = NativeModules;

// React Native port of Android's SignUpOTPVerification Activity. iOS has no
// SMS User Consent API (the Android auto-read), so the field just uses
// textContentType="oneTimeCode" — iOS surfaces the received code in the
// QuickType bar automatically and the user taps it in.
const OtpVerification = ({ navigation, route, rootNavigation }) => {
  const params = route?.params || {};
  // The verify identifier: phone, or the email when the server said the OTP
  // went by email (verification_method === 'email').
  const routeIdentifier =
    params.verificationMethod === 'email' && params.email
      ? String(params.email).trim()
      : params.identifier;

  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);

  // Session-expiry re-login (the error banner's "Sign in") reuses this
  // same screen as a plain top-level route — no rootNavigation prop, no
  // signup account to create. Verifying just refreshes the token in place.
  const isRelogin = params.mode === 'relogin';
  // Where this screen sent a code: null until the person asked for one.
  const [sentTo, setSentTo] = useState(null);
  // Set when an admin or business account still has its second check to do.
  const [secondCheck, setSecondCheck] = useState(null);
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginError, setLoginError] = useState('');
  const identifier = routeIdentifier || sentTo;
  useEffect(() => {
    if (!isRelogin || routeIdentifier) return;
    let active = true;
    OnboardingModule.getStudentNameAndEmail((_name, email, phone) => {
      if (active) setLoginIdentifier((typed) => typed || phone || email || '');
    });
    return () => { active = false; };
  }, [isRelogin, routeIdentifier]);

  const [resendSeconds, setResendSeconds] = useState(0);
  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = setTimeout(() => setResendSeconds(value => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendSeconds]);

  const onResend = async () => {
    if (busy || resendSeconds > 0 || !identifier) return;
    setBusy(true);
    try {
      await sendLoginOtp(identifier);
      setOtp('');
      setResendSeconds(30);
      Alert.alert('Code requested', 'Check your email inbox and spam folder. Use the most recent code.');
    } catch (error) {
      Alert.alert('Could not request a code', failureText(error, 'No new code was sent.'));
    } finally {
      setBusy(false);
    }
  };

  const onVerify = async () => {
    if (!otp || otp.length < 4) {
      alert('Enter the 4-digit code');
      return;
    }
    setBusy(true);
    try {
      const res = await verifyOtp({ identifier, otp });
      if (isVerifySuccess(res)) {
        // 2026-08-18 — for an email-verified account (verificationMethod
        // === 'email'), the server's own varify_otp response has been
        // observed echoing the verification identifier (the email) back
        // in its `phone_number` field. Blindly trusting res.phone_number
        // then persists the EMAIL into the phone slot, and re-login sends
        // its OTP to that stored value. params.identifier is the phone the user actually
        // typed on the previous screen and is never email-shaped, so it's
        // the trustworthy fallback — and now the preferred value whenever
        // the server's response looks like an email rather than a phone.
        const serverPhone = res.phone_number;
        const phone =
          serverPhone && !String(serverPhone).includes('@')
            ? serverPhone
            : (params.identifier ?? '');

        // Persist what we got back, mirroring the Android Activity: token is
        // the Bearer for every future call; user_id marks the account as
        // logged in; name/email/phone keep the profile in sync.
        if (typeof OnboardingModule?.setAccessToken === 'function' && res.access_token) {
          await OnboardingModule.setAccessToken(res.access_token);
        }
        if (typeof OnboardingModule?.setUser_id === 'function' && res.user_id != null) {
          await OnboardingModule.setUser_id(String(res.user_id));
        }
        // The account's own email, only from the answer and never the typed
        // one: getAccountEmail answers it, as Android's LOGGED_IN_EMAIL
        // (socialAuth.js sends it to link-hevolve). After setUser_id, which
        // drops the previous account's.
        if (typeof OnboardingModule?.setAccountEmail === 'function' && res.email_address) {
          OnboardingModule.setAccountEmail(res.email_address);
        }
        const adminCheck = needsSecondCheck(res);
        // Without an email in the answer there is none to store: keep the
        // saved profile, as Android does.
        if (!adminCheck && typeof OnboardingModule?.createStudentNameAndEmail === 'function') {
          OnboardingModule.createStudentNameAndEmail(
            res.name ?? params.name ?? '',
            res.email_address ?? params.email ?? '',
            phone,
          );
        }
        // The social login (services/socialAuth.js, shared with Android) is
        // bound to the account token, so the new token starts a fresh
        // exchange on the next social call.
        try { DeviceEventEmitter.emit('authChanged'); } catch (_) {}
        const goToApp = () => {
          if (isRelogin) {
            // Registered as a top-level App.tsx route — this screen's own
            // `navigation` IS the shared stack, so just return to whatever screen 401'd instead of resetting.
            if (navigation?.canGoBack?.()) {
              navigation.goBack();
            } else if (typeof navigation?.reset === 'function') {
              navigation.reset({ index: 0, routes: [{ name: 'MainScreen' }] });
            }
            return;
          }
          // Signup complete — leave the (independent) signup nav tree and enter
          // the app at MainScreen, like Android's navigateToTeachOrRevisionActivity.
          // rootNavigation is the OUTER App.tsx stack, passed in by SignUpCombined
          // (this screen's own `navigation` is the inner NavigationIndependentTree
          // and can't see MainScreen). reset() so Back can't return to signup.
          if (rootNavigation && typeof rootNavigation.reset === 'function') {
            rootNavigation.reset({ index: 0, routes: [{ name: 'MainScreen' }] });
          } else {
            alert(
              'Verified, but could not open the app automatically. Please relaunch.',
            );
          }
        };
        if (adminCheck) {
          // An email-verified login has no phone to fill in unless the server
          // names it.
          setSecondCheck({
            phone: String(phone).includes('@') ? '' : phone,
            onDone: goToApp,
          });
          return;
        }
        Alert.alert(
          'Verified',
          isRelogin ? 'You are signed back in.' : 'You are signed up.',
          [{ text: 'OK', onPress: goToApp }],
        );
      } else {
        // Server reports failure via `detail` ("Wrong OTP" / "OTP Expired").
        alert(res.detail || 'Verification failed. Please try again.');
      }
    } catch (e) {
      // A wrong or expired code can come back as an HTTP error too.
      alert(failureText(e, 'Could not verify the code.'));
    } finally {
      setBusy(false);
    }
  };

  if (secondCheck) return <AdminSecondCheck {...secondCheck} />;

  if (isRelogin && !identifier) {
    const requestCode = async () => {
      if (busy || !loginIdentifier.trim()) return;
      setBusy(true);
      setLoginError('');
      try {
        await sendLoginOtp(loginIdentifier.trim());
        setSentTo(loginIdentifier.trim());
        setResendSeconds(30);
      } catch (error) { setLoginError(failureText(error, 'Could not send a code.')); }
      finally { setBusy(false); }
    };
    return (
      <View style={styles.container}>
        <Text style={styles.title}>Sign in again</Text>
        <Text style={styles.subtitle}>Enter the email or phone number you use on Nunba desktop.</Text>
        <TextInput accessibilityLabel="Login email or phone" value={loginIdentifier} onChangeText={setLoginIdentifier}
          autoCapitalize="none" autoCorrect={false} keyboardType="email-address" style={styles.otpInput} />
        {!!loginError && <Text accessibilityRole="alert">{loginError}</Text>}
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Send login code" style={styles.btn} onPress={requestCode} disabled={busy || !loginIdentifier.trim()}>
          <Text style={styles.btnText}>{busy ? 'Sending…' : 'Send code'}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{i18next.t('Verify your number')}</Text>
      <Text style={styles.subtitle}>
        Enter the 4-digit code sent to {identifier || 'your number'}
      </Text>

      <TextInput
        style={styles.otpInput}
        value={otp}
        onChangeText={(t) => setOtp(t.replace(/[^0-9]/g, '').slice(0, 4))}
        placeholder="••••"
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoFocus
        maxLength={4}
      />

      <TouchableOpacity
        style={[styles.btn, busy && styles.btnDisabled]}
        onPress={onVerify}
        disabled={busy}
      >
        {busy ? (
          <ActivityIndicator color="#FFFFFF" />
        ) : (
          <Text style={styles.btnText}>{i18next.t('Verify')}</Text>
        )}
      </TouchableOpacity>

      {identifier && (
        <TouchableOpacity
          onPress={onResend}
          disabled={busy || resendSeconds > 0}
          accessibilityRole="button"
          accessibilityLabel="Resend code"
        >
          <Text style={styles.backText}>
            {resendSeconds > 0 ? `Resend in ${resendSeconds}s` : 'Resend code'}
          </Text>
        </TouchableOpacity>
      )}

      {navigation?.canGoBack?.() && (
        <TouchableOpacity onPress={() => navigation.goBack()} disabled={busy}>
          <Text style={styles.backText}>Change number</Text>
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: wp('8%'),
  },
  title: {
    marginTop: hp('14%'),
    fontFamily: 'Roboto-Medium',
    fontSize: wp('6%'),
    color: '#000000',
  },
  subtitle: {
    marginTop: hp('2%'),
    marginBottom: hp('6%'),
    fontFamily: 'Roboto-Regular',
    fontSize: wp('4%'),
    color: '#676767',
    textAlign: 'center',
  },
  otpInput: {
    width: wp('55%'),
    textAlign: 'center',
    letterSpacing: wp('4%'),
    fontFamily: 'Roboto-Regular',
    fontSize: wp('8%'),
    color: '#000000',
    borderBottomWidth: hp('0.2%'),
    borderBottomColor: '#0078FF',
    marginBottom: hp('6%'),
    paddingVertical: hp('1%'),
  },
  btn: {
    width: wp('55%'),
    height: hp('5.7%'),
    backgroundColor: '#0078FF',
    borderRadius: hp('3%'),
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  btnText: {
    fontFamily: 'Roboto-Medium',
    fontSize: wp('4.3%'),
    color: '#FFFFFF',
  },
  backText: {
    marginTop: hp('3%'),
    fontFamily: 'Roboto-Regular',
    fontSize: wp('4%'),
    color: '#0078FF',
  },
});

export default OtpVerification;
