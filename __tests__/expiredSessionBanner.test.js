/**
 * An expired session shows the shared banner; its "Sign in" asks the native
 * side to open the login screen.  Before, App.tsx sent a new SMS and email
 * code on a 401, up to every 10 seconds, and only the newest one worked.
 */
import React from 'react';
import {act, create} from 'react-test-renderer';
const mockListeners = {};
const mockOpenLogin = jest.fn();
jest.mock('react-native', () => ({
  NativeModules: {OnboardingModule: {openLogin: mockOpenLogin}},
  DeviceEventEmitter: {addListener: (n, f) => { mockListeners[n] = f; return {remove: () => {}}; }},
  Animated: {View: 'AnimatedView', Value: function V() {}, timing: () => ({start: done => done && done()})},
  View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', StyleSheet: {create: x => x},
}));
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => 'Icon');
const Banner = require('../js/shared/components/shared/ApiErrorBanner').default;

test('Sign in on an expired session opens the login screen', async () => {
  jest.useFakeTimers();
  let root;
  await act(async () => { root = create(<Banner />); });
  await act(async () => mockListeners.ApiError({status: 401, path: '/posts'}));
  await act(async () => root.root.findByProps({accessibilityLabel: 'Sign in'}).props.onPress());
  expect(mockOpenLogin).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  jest.useRealTimers();
});

// Source guard beside the behaviour above: App.tsx is too large to render here.
test('App mounts the banner and sends no code itself', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'App.tsx'), 'utf8');
  expect(app).toContain('<ApiErrorBanner />');
  expect(app).not.toContain('sendLoginOtp');
});
