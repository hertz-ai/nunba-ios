/**
 * AgentsHub hides the stack header, so it draws its own way back.  On an
 * iPhone (no hardware back button) the screen had none: the only way out
 * was the edge swipe.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Image: 'Image',
  TouchableOpacity: 'TouchableOpacity',
  TextInput: 'TextInput',
  SafeAreaView: 'SafeAreaView',
  StatusBar: 'StatusBar',
  ScrollView: 'ScrollView',
  RefreshControl: () => null,
  FlatList: 'FlatList',
  ActivityIndicator: 'ActivityIndicator',
  Platform: { OS: 'ios' },
  StyleSheet: { create: (s) => s },
  NativeModules: {},
}));

const mockNav = { navigate: jest.fn(), goBack: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock('@react-navigation/native', () => ({ useNavigation: () => mockNav }));
jest.mock('react-native-vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-responsive-screen', () => ({
  widthPercentageToDP: () => 10,
  heightPercentageToDP: () => 10,
}));
jest.mock('../js/shared/services/chatApi', () => ({
  chatApi: { getCustomBots: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../js/shared/services/apiHelpers', () => ({ getUserIdOrZero: jest.fn().mockResolvedValue(1) }));

const AgentsHubScreen = require('../js/shared/components/CommunityView/screens/AgentsHubScreen').default;

async function render() {
  let tree;
  await act(async () => { tree = renderer.create(<AgentsHubScreen />); });
  return tree;
}

const backButtons = (tree) =>
  tree.root.findAll((n) => n.type === 'TouchableOpacity' && n.props.accessibilityLabel === 'Go back');

beforeEach(() => jest.clearAllMocks());

test('a pushed AgentsHub shows a back button that goes back', async () => {
  mockNav.canGoBack.mockReturnValue(true);
  const tree = await render();
  const [back] = backButtons(tree);
  expect(back).toBeDefined();
  act(() => back.props.onPress());
  expect(mockNav.goBack).toHaveBeenCalledTimes(1);
});

test('with nothing to go back to there is no back button', async () => {
  mockNav.canGoBack.mockReturnValue(false);
  const tree = await render();
  expect(backButtons(tree)).toHaveLength(0);
});

test('the header names the screen', async () => {
  const tree = await render();
  const titles = tree.root.findAll((n) => n.type === 'Text' && n.props.accessibilityRole === 'header');
  expect(titles.map((t) => t.props.children)).toEqual(['Agents']);
});
