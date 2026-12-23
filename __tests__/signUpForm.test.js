/** The phone, email and name step of sign-up, driven through its Submit button. */
import React from 'react';
import {act, create} from 'react-test-renderer';
const mockWindow = {width: 400, height: 800};
const mockPost = jest.fn();
const mockSaved = {phone: null};
jest.mock('react-native', () => ({
  NativeModules: {OnboardingModule: {
    getStudentNameAndEmail: cb => cb('Demo', 'demo@example.test', mockSaved.phone),
    createStudentNameAndEmail: () => {},
  }},
  DeviceEventEmitter: {addListener: () => ({remove: () => {}})},
  useWindowDimensions: () => mockWindow,
  StyleSheet: {create: x => x, absoluteFillObject: {}},
  TouchableHighlight: 'TouchableHighlight', TouchableOpacity: 'TouchableOpacity', ScrollView: 'ScrollView', View: 'View', Text: 'Text',
  Button: 'Button', Image: 'Image', TextInput: 'TextInput', SafeAreaView: 'SafeAreaView',
}));
jest.mock('react-native-animatable', () => ({View: 'AnimatableView'}));
jest.mock('react-native-responsive-screen', () => ({widthPercentageToDP: () => 10, heightPercentageToDP: () => 10}));
jest.mock('react-native-country-codes-picker', () => 'CountryPicker');
jest.mock('axios', () => ({create: () => ({post: mockPost})}));
jest.mock('../js/shared/zustandStore', () => () => ({preferred_language: 'en-US', setpreferred_language: () => {}}));
const Form = require('../js/shared/components/SignUp/PhoneEmailandName').default;

const submit = async () => {
  let root;
  await act(async () => { root = create(<Form navigation={{navigate: jest.fn()}} />); });
  const phone = root.root.findAllByType('TextInput').find(i => i.props.value === '' && i.props.onChangeText);
  if (phone) await act(async () => phone.props.onChangeText('9000000000'));
  const button = root.root.findAllByType('TouchableOpacity')
    .find(b => b.findAllByType('Text').some(t => t.props.children === 'Submit'));
  await act(async () => { await button.props.onPress(); });
  await act(async () => root.unmount());
};
beforeEach(() => { global.alert = jest.fn(); mockPost.mockReset(); mockSaved.phone = null; });

test.each([['portrait', 400, 800], ['landscape', 800, 400]])(
  '%s asks for the country code before it registers a new number', async (_n, width, height) => {
    Object.assign(mockWindow, {width, height});
    await submit();
    expect(global.alert).toHaveBeenCalledWith('Select Country Code');
    expect(mockPost).not.toHaveBeenCalled();
  });

test.each([
  ['a refused sign-up says what the server said', {response: {status: 409, data: {detail: 'Already registered'}}}, 'Already registered'],
  ['no answer is the connection', new Error('Network Error'), 'Could not sign you up. Check your connection and try again.'],
])('%s', async (_n, error, says) => {
  Object.assign(mockWindow, {width: 400, height: 800});
  mockSaved.phone = '+919000000000';
  mockPost.mockRejectedValue(error);
  await submit();
  expect(global.alert).toHaveBeenCalledWith(says);
});
