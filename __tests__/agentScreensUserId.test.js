/**
 * The agent screens name the signed-in user through OnboardingModule, on
 * Android and iOS.  Before getUserIdOrZero, both screens asked
 * ActivityStarterModule.getUser_Id, which no platform defines, and sent
 * user_id 0: AgentsHub listed no agents and CustomBotChat talked to the
 * default agent (nunba-ios #4, 2026-11-27; audit of #193, 2026-12-08).
 */

let mockNativeModules;
jest.mock('react-native', () => ({
  get NativeModules() { return mockNativeModules; },
  View: 'View', Text: 'Text', Image: 'Image', TouchableOpacity: 'TouchableOpacity',
  TextInput: 'TextInput', SafeAreaView: 'SafeAreaView', StatusBar: 'StatusBar',
  ScrollView: 'ScrollView', RefreshControl: () => null, FlatList: 'FlatList',
  ActivityIndicator: 'ActivityIndicator', KeyboardAvoidingView: 'KeyboardAvoidingView',
  Platform: { OS: 'ios', select: (o) => o.ios },
  StyleSheet: { create: (s) => s, flatten: (s) => s },
  Animated: {
    Value: function Value() { return { setValue: () => {} }; },
    View: 'Animated.View',
    timing: () => ({ start: () => {} }),
    sequence: () => ({ start: () => {} }),
    loop: () => ({ start: () => {}, stop: () => {} }),
    delay: () => ({ start: () => {} }),
  },
}));
jest.mock('../js/shared/services/endpointResolver', () => ({}));
// iOS: the native spec is not auto-mocked here.
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../js/shared/components/shared/EmptyState', () => ({ __esModule: true, default: () => null }));
jest.mock('../js/shared/components/shared/listPerf', () => ({ flatListVirtualizationProps: () => ({}) }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() }),
  useRoute: () => ({ params: { botId: 'p-7', botName: 'Teddy' } }),
}));
jest.mock('react-native-vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-responsive-screen', () => ({
  widthPercentageToDP: () => 10, heightPercentageToDP: () => 10,
}));
jest.mock('../js/shared/services/chatApi', () => ({
  chatApi: {
    getCustomBots: jest.fn().mockResolvedValue([]),
    customGpt: jest.fn().mockResolvedValue({ message: 'hi' }),
  },
}));

const iosModules = () => ({
  OnboardingModule: { getUser_id: (cb) => cb('17350') },
});

const flush = () => new Promise((r) => setTimeout(r, 0));
global.requestAnimationFrame = global.requestAnimationFrame || ((cb) => setTimeout(cb, 0));

describe('getUserIdOrZero', () => {
  beforeEach(() => jest.resetModules());

  test('Android reads the OnboardingModule user too', async () => {
    // ActivityStarterModule defines no getUser_Id on any platform (audit of
    // #193): a mock of one is never consulted.
    mockNativeModules = {
      ActivityStarterModule: { getUser_Id: () => 42 },
      OnboardingModule: { getUser_id: (cb) => cb('17350') },
    };
    const { getUserIdOrZero } = require('../js/shared/services/apiHelpers');
    expect(await getUserIdOrZero()).toBe(17350);
  });

  test('iOS reads the OnboardingModule user', async () => {
    mockNativeModules = iosModules();
    const { getUserIdOrZero } = require('../js/shared/services/apiHelpers');
    expect(await getUserIdOrZero()).toBe(17350);
  });

  test('no one signed in is 0', async () => {
    mockNativeModules = { OnboardingModule: { getUser_id: (cb) => cb(null) } };
    const { getUserIdOrZero } = require('../js/shared/services/apiHelpers');
    expect(await getUserIdOrZero()).toBe(0);
  });
});

describe('the agent screens on iOS', () => {
  let React;
  let TestRenderer;
  let chatApi;

  beforeEach(() => {
    jest.resetModules();
    mockNativeModules = iosModules();
    React = require('react');
    TestRenderer = require('react-test-renderer');
    chatApi = require('../js/shared/services/chatApi').chatApi;
  });

  test('AgentsHub lists the signed-in user\'s agents', async () => {
    const AgentsHubScreen = require('../js/shared/components/CommunityView/screens/AgentsHubScreen').default;
    await TestRenderer.act(async () => {
      TestRenderer.create(React.createElement(AgentsHubScreen));
    });
    await TestRenderer.act(async () => { await flush(); });
    expect(chatApi.getCustomBots).toHaveBeenCalledWith(17350);
  });

  test('CustomBotChat sends the turn as the signed-in user, to that agent', async () => {
    const CustomBotChatScreen = require('../js/shared/components/CommunityView/screens/CustomBotChatScreen').default;
    let root;
    await TestRenderer.act(async () => {
      root = TestRenderer.create(React.createElement(CustomBotChatScreen));
    });
    const input = root.root.findByType('TextInput');
    await TestRenderer.act(async () => { input.props.onChangeText('hello'); });
    const send = root.root.findByProps({ accessibilityLabel: 'Send message' });
    await TestRenderer.act(async () => { await send.props.onPress(); });
    await TestRenderer.act(async () => { await flush(); });
    expect(chatApi.customGpt).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 17350, bot_id: 'p-7', prompt_id: 'p-7', prompt_name: 'Teddy',
    }));
  });
});
