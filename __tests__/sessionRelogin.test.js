import React from 'react';
import {act, create} from 'react-test-renderer';
const mockOnboarding = {
 getStudentNameAndEmail: jest.fn(),
 setAccessToken: jest.fn(async () => ({})), setUser_id: jest.fn(async () => ({})),
 createStudentNameAndEmail: jest.fn(),
};
jest.mock('react-native', () => ({
 NativeModules: {OnboardingModule: mockOnboarding},
 DeviceEventEmitter: {emit: jest.fn()}, Alert: {alert: jest.fn()},
 View: 'View', Text: 'Text', TextInput: 'TextInput', TouchableOpacity: 'TouchableOpacity', ActivityIndicator: 'ActivityIndicator', SafeAreaView: 'SafeAreaView',
 StyleSheet: {create: x => x},
}));
jest.mock('react-native-responsive-screen', () => ({widthPercentageToDP: () => 10, heightPercentageToDP: () => 10}));
// i18next as it is when this screen opens by itself: never started, so t() is
// undefined.  Only the sign-up screens start it.
jest.mock('i18next', () => ({t: () => undefined}));
jest.mock('react-native-webview', () => ({WebView: 'WebView'}));
jest.mock('axios', () => ({create: () => ({post: jest.fn()})}));
jest.mock('../js/ios/services/signupApi', () => ({
 ...jest.requireActual('../js/ios/services/signupApi'), sendLoginOtp: jest.fn(), verifyOtp: jest.fn(),
}));
const {sendLoginOtp, verifyOtp} = require('../js/ios/services/signupApi');
const Screen = require('../js/ios/screens/OtpVerification').default;
let root;
beforeEach(() => {
 jest.clearAllMocks();
 global.alert = jest.fn();
 mockOnboarding.getStudentNameAndEmail.mockImplementation(cb => cb('', '', ''));
});
afterEach(async () => {if (root) await act(async () => root.unmount());});
test('missing saved identity lets the user request a fresh login code', async () => {
 sendLoginOtp.mockResolvedValue({success: true});
 await act(async () => {root = create(<Screen route={{params: {mode: 'relogin'}}} navigation={{}} />);});
 await act(async () => root.root.findByProps({accessibilityLabel: 'Login email or phone'}).props.onChangeText('person@example.test'));
 await act(async () => root.root.findByProps({accessibilityLabel: 'Send login code'}).props.onPress());
 expect(sendLoginOtp).toHaveBeenCalledWith('person@example.test');
 expect(JSON.stringify(root.toJSON())).toContain('Enter the 4-digit code sent to');
 expect(JSON.stringify(root.toJSON())).toContain('person@example.test');
});
test('the code screen names its button and title without the sign-up screens', async () => {
 await act(async () => {root = create(<Screen route={{params: {identifier: '9000000000'}}} navigation={{}} />);});
 expect(root.root.findAllByProps({children: 'Verify'}).length).toBeGreaterThan(0);
 expect(JSON.stringify(root.toJSON())).toContain('Verify your number');
});
test('failed code request keeps the login form available with an error', async () => {
 sendLoginOtp.mockRejectedValue(new Error('offline'));
 await act(async () => {root = create(<Screen route={{params: {mode: 'relogin'}}} navigation={{}} />);});
 await act(async () => root.root.findByProps({accessibilityLabel: 'Login email or phone'}).props.onChangeText('person@example.test'));
 await act(async () => root.root.findByProps({accessibilityLabel: 'Send login code'}).props.onPress());
 expect(JSON.stringify(root.toJSON())).toContain('Could not send a code');
 expect(root.root.findByProps({accessibilityLabel: 'Send login code'}).props.disabled).toBe(false);
});

const text = () => JSON.stringify(root.toJSON());
const openRelogin = () => act(async () => {root = create(<Screen route={{params: {mode: 'relogin'}}} navigation={{canGoBack: () => true, goBack}} />);});
const goBack = jest.fn();
const tapSend = () => act(async () => root.root.findByProps({accessibilityLabel: 'Send login code'}).props.onPress());
const enterCode = async () => {
 await act(async () => root.root.findByProps({textContentType: 'oneTimeCode'}).props.onChangeText('1234'));
 await act(async () => root.root.findByProps({children: 'Verify'}).parent.props.onPress());
};

test('opening sign-in again sends no code until the person taps, with the saved number filled in', async () => {
 mockOnboarding.getStudentNameAndEmail.mockImplementation(cb => cb('Demo', 'd@example.test', '9000000000'));
 await openRelogin();
 expect(sendLoginOtp).not.toHaveBeenCalled();
 expect(text()).not.toContain('Enter the 4-digit code');
 expect(root.root.findByProps({accessibilityLabel: 'Login email or phone'}).props.value).toBe('9000000000');
 sendLoginOtp.mockResolvedValue({});
 await tapSend();
 expect(sendLoginOtp).toHaveBeenCalledTimes(1);
 expect(sendLoginOtp).toHaveBeenCalledWith('9000000000');
});

test.each([
 ['a refused code says what the server said', {response: {status: 400, data: {detail: 'OTP Expired'}}}, 'OTP Expired', null],
 ['a refusal with no words does not blame the connection', {response: {status: 500, data: {}}}, 'Could not verify the code', 'connection'],
 ['no answer at all is the connection', new Error('Network Error'), 'Check your connection', null],
])('%s', async (_name, error, says, never) => {
 verifyOtp.mockRejectedValue(error);
 await act(async () => {root = create(<Screen route={{params: {identifier: '9000000000'}}} navigation={{}} />);});
 await enterCode();
 const said = global.alert.mock.calls[0][0];
 expect(said).toContain(says);
 if (never) expect(said).not.toContain(never);
});

test('an admin account is sent to the second check before it enters the app', async () => {
 mockOnboarding.getStudentNameAndEmail.mockImplementation(cb => cb('', '', '9000000000'));
 sendLoginOtp.mockResolvedValue({});
 verifyOtp.mockResolvedValue({user_id: 7, access_token: 't', phone_number: '9000000000'});
 await openRelogin();
 await tapSend();
 await enterCode();
 const page = root.root.findByType('WebView');
 expect(page.props.source.uri).toBe('https://hevolvechat.hertzai.com/teacher/signin');
 expect(goBack).not.toHaveBeenCalled();
 expect(mockOnboarding.createStudentNameAndEmail).not.toHaveBeenCalled();
 await act(async () => page.props.onMessage({nativeEvent: {data: JSON.stringify({name: 'setTeacherDetails'})}}));
 expect(goBack).not.toHaveBeenCalled();
 await act(async () => page.props.onMessage({nativeEvent: {data: JSON.stringify({name: 'setPaymentStatus'})}}));
 expect(goBack).toHaveBeenCalledTimes(1);
});
