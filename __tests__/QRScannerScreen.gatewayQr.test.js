/** Which pairing screen opens comes from HARTOS's catalog, not the channel's name. */
import React from 'react';
import {act, create} from 'react-test-renderer';
const mockRoute = {params: {}};
jest.mock('react-native', () => ({
  View: 'View', Text: 'Text', TextInput: 'TextInput', TouchableOpacity: 'TouchableOpacity', StatusBar: 'StatusBar',
  ActivityIndicator: 'ActivityIndicator', Image: 'Image', Alert: {alert: jest.fn()}, StyleSheet: {create: x => x},
}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView'}));
jest.mock('react-native-responsive-screen', () => ({widthPercentageToDP: () => 10, heightPercentageToDP: () => 10}));
jest.mock('react-native-animatable', () => ({View: 'AnimatableView'}));
jest.mock('react-native-vector-icons/Ionicons', () => 'Icon');
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => 'Icon');
jest.mock('react-native-camera-kit', () => ({CameraScreen: 'CameraScreen'}), {virtual: true});
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({popToTop: () => {}, goBack: () => {}}), useRoute: () => mockRoute}));
jest.mock('../js/shared/services/socialApi', () => ({channelBindingForUi: x => x, channelsApi: {
  whatsappStatus: jest.fn(async () => ({success: false})), bindings: jest.fn(async () => ({success: true, data: []})),
}}));
const store = require('../js/shared/channelStore').default;
const {channelsApi} = require('../js/shared/services/socialApi');
const Screen = require('../js/shared/components/CommunityView/screens/QRScannerScreen').default;

test.each([
  ['whatsapp', 'gateway_qr', true],
  ['some_new_channel', 'gateway_qr', true],
  ['telegram', 'bot_token', false],
])('%s linked by %s: gateway pairing is %s', async (channel, auth_method, gateway) => {
  channelsApi.whatsappStatus.mockClear();
  mockRoute.params = {channel, channelName: channel};
  store.setState({catalog: {[channel]: {auth_method}}});
  let root;
  await act(async () => { root = create(<Screen />); });
  expect(channelsApi.whatsappStatus.mock.calls.length > 0).toBe(gateway);
  await act(async () => root.unmount());
});
