/**
 * The OTP screen stores the verified account and nothing else: the email it
 * stores is what OnboardingModule.getAccountEmail answers (Android's
 * LOGGED_IN_EMAIL), and the HARTOS social login is left to the vendored
 * services/socialAuth.js.  Before, this screen ran its own link-hevolve call
 * and kept the result in an iOS-only Keychain slot.
 */
import React from 'react';
import {act, create} from 'react-test-renderer';
const mockOnboarding = {
  getStudentNameAndEmail: jest.fn(cb => cb('', '', '')),
  setAccessToken: jest.fn(async () => ({stored: true})),
  setUser_id: jest.fn(async () => ({stored: true})),
  setAccountEmail: jest.fn(),
  createStudentNameAndEmail: jest.fn(),
};
jest.mock('react-native', () => ({
  NativeModules: {OnboardingModule: mockOnboarding},
  DeviceEventEmitter: {emit: jest.fn()}, Alert: {alert: jest.fn()},
  View: 'View', Text: 'Text', TextInput: 'TextInput', TouchableOpacity: 'TouchableOpacity', ActivityIndicator: 'ActivityIndicator',
  StyleSheet: {create: x => x},
}));
jest.mock('react-native-responsive-screen', () => ({widthPercentageToDP: () => 10, heightPercentageToDP: () => 10}));
jest.mock('i18next', () => ({t: x => x}));
jest.mock('react-native-webview', () => ({WebView: 'WebView'}));
jest.mock('../js/ios/screens/AdminSecondCheck', () => ({__esModule: true, default: 'AdminSecondCheck'}));
jest.mock('axios', () => ({create: () => ({post: jest.fn()})}));
jest.mock('../js/ios/services/signupApi', () => ({
  ...jest.requireActual('../js/ios/services/signupApi'), sendLoginOtp: jest.fn(), verifyOtp: jest.fn(),
}));
const {DeviceEventEmitter} = require('react-native');
const {verifyOtp} = require('../js/ios/services/signupApi');
const Screen = require('../js/ios/screens/OtpVerification').default;

let root;
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn();
});
afterEach(async () => { if (root) await act(async () => root.unmount()); });

test('a verified code stores the token, user id and account email, and runs no social login of its own', async () => {
  verifyOtp.mockResolvedValue({user_id: 42, access_token: 'acct-token', name: 'Demo', email_address: 'demo@example.test', phone_number: '9000000000'});
  await act(async () => { root = create(<Screen route={{params: {identifier: '9000000000', name: 'Demo'}}} navigation={{}} />); });
  await act(async () => root.root.findByProps({textContentType: 'oneTimeCode'}).props.onChangeText('1234'));
  await act(async () => root.root.findByProps({children: 'Verify'}).parent.props.onPress());
  expect(verifyOtp).toHaveBeenCalledWith({identifier: '9000000000', otp: '1234'});
  expect(mockOnboarding.setAccessToken).toHaveBeenCalledWith('acct-token');
  expect(mockOnboarding.setUser_id).toHaveBeenCalledWith('42');
  expect(mockOnboarding.createStudentNameAndEmail).toHaveBeenCalledWith('Demo', 'demo@example.test', '9000000000');
  expect(mockOnboarding.setAccountEmail).toHaveBeenCalledWith('demo@example.test');
  // setUser_id drops the previous account's email, so it runs first.
  expect(mockOnboarding.setUser_id.mock.invocationCallOrder[0])
    .toBeLessThan(mockOnboarding.setAccountEmail.mock.invocationCallOrder[0]);
  expect(mockOnboarding.setHartosToken).toBeUndefined();
  expect(global.fetch).not.toHaveBeenCalled();
  expect(DeviceEventEmitter.emit).toHaveBeenCalledWith('authChanged');
});

// Review of #2: the typed email was stored, and later sent, as the account's.
test('an answer with no email never makes the typed one the account email', async () => {
  verifyOtp.mockResolvedValue({user_id: 42, access_token: 'acct-token', name: 'Demo', phone_number: '9000000000'});
  await act(async () => { root = create(<Screen route={{params: {identifier: '9000000000', name: 'Demo', email: 'typed@example.test'}}} navigation={{}} />); });
  await act(async () => root.root.findByProps({textContentType: 'oneTimeCode'}).props.onChangeText('1234'));
  await act(async () => root.root.findByProps({children: 'Verify'}).parent.props.onPress());
  expect(mockOnboarding.setUser_id).toHaveBeenCalledWith('42');
  expect(mockOnboarding.setAccountEmail).not.toHaveBeenCalled();
});
