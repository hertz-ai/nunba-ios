import React, { useRef } from 'react';
import { SafeAreaView, StyleSheet, Text } from 'react-native';
import { WebView } from 'react-native-webview';

// Android's second check for admin and business accounts
// (LoginOtpVerification -> SignUpTeacherActivity): the server answers a right
// code with a token but no email_address, and the person then signs in with
// their phone number on this page.
export const ADMIN_SIGN_IN_URL = 'https://hevolvechat.hertzai.com/teacher/signin';

// The page calls window.Handy (Android's MyJavascriptInterface) when it is
// done.  Set before the page's own scripts run.
const HANDY = `
  (function () {
    function send(name) {
      return function (data) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ name: name, data: data }));
      };
    }
    window.Handy = {
      setPaymentStatus: send('setPaymentStatus'),
      setTeacherDetails: send('setTeacherDetails'),
      setTransactionId: send('setTransactionId'),
      onJavaScriptCalled: send('onJavaScriptCalled')
    };
  })();
  true;
`;

// Fills in the phone number and asks for the code, as SignUpTeacherActivity
// does with the same selectors.
const fillPhone = (phone) => `
  (function () {
    var input = document.querySelector('.makeStyles-form-3 #phoneNumber');
    if (!input) return;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
      .set.call(input, ${JSON.stringify(String(phone))});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
    setTimeout(function () {
      var button = document.querySelector('.makeStyles-form-3 button[type="button"]');
      if (button) button.click();
    }, 2000);
  })();
  true;
`;

const AdminSecondCheck = ({ phone, onDone }) => {
  const web = useRef(null);
  const filled = useRef(false);
  const onLoadEnd = () => {
    // Once: each run asks the server for another code.
    if (filled.current || !phone) return;
    filled.current = true;
    web.current?.injectJavaScript(fillPhone(phone));
  };
  const onMessage = (event) => {
    let message = null;
    try { message = JSON.parse(event.nativeEvent.data); } catch (_) { return; }
    // The call on which Android opens the app (navigateToBottomNavigation).
    if (message?.name === 'setPaymentStatus') onDone();
  };
  return (
    <SafeAreaView style={styles.root}>
      <Text style={styles.note}>
        {phone
          ? 'Admin check: we filled in your phone number. A second code is on its way.'
          : 'Admin check: enter your phone number to get a second code.'}
      </Text>
      <WebView
        ref={web}
        source={{ uri: ADMIN_SIGN_IN_URL }}
        userAgent="hevolvedroid"
        injectedJavaScriptBeforeContentLoaded={HANDY}
        onLoadEnd={onLoadEnd}
        onMessage={onMessage}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FFFFFF' },
  note: { padding: 16, fontSize: 15, color: '#000000', textAlign: 'center' },
});

export default AdminSecondCheck;
