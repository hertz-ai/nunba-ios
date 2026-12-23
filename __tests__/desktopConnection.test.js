/**
 * Privacy has no desktop address to type (review of #2: the owner ruled it
 * out; pairing will use the pairing code).  The screen is Android's own copy.
 */
import React from 'react';
import {act, create} from 'react-test-renderer';
jest.mock('react-native', () => ({
  // Even a build whose native side still had the method shows no field.
  NativeModules: {PeerLinkModule: {setDesktopEndpoint: jest.fn()}},
  ActivityIndicator: 'ActivityIndicator', Modal: 'Modal', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', TouchableOpacity: 'TouchableOpacity', View: 'View',
  StyleSheet: {create: x => x},
}));
jest.mock('react-native-responsive-screen', () => ({widthPercentageToDP: () => 10, heightPercentageToDP: () => 10}));
jest.mock('react-native-vector-icons/MaterialIcons', () => 'Icon');
jest.mock('../js/shared/services/socialApi', () => ({consentApi: {list: jest.fn(async () => ({success: true, data: {consents: []}})), grant: jest.fn(), revoke: jest.fn()}}));
const Screen = require('../js/shared/components/CommunityView/screens/PrivacySettingsScreen').default;

test('Privacy asks for no desktop address', async () => {
  let root;
  await act(async () => { root = create(<Screen />); });
  expect(root.root.findAllByType('TextInput')).toHaveLength(0);
  expect(JSON.stringify(root.toJSON())).not.toContain('desktop address');
  await act(async () => root.unmount());
});
