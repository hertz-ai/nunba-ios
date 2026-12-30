/**
 * AllFeaturesScreen on iOS: a tile REPLACES the grid.
 *
 * The grid is a transparentModal; on iOS a screen pushed on top of it
 * opened inside the overlay (stacked sheet edges, dark clock on a dark
 * screen, measured on an iPhone 16 Pro 2026-12-03).  The Android
 * behaviour (push, Back returns to the grid) is pinned in
 * AllFeaturesScreen.test.js.
 *
 * (mocks below follow AllFeaturesScreen.test.js)
 *
 * Follows InboxScreen.test.js pattern: heavily mock react-native to
 * avoid pulling native deps, then render with react-test-renderer +
 * act and assert against collectText() output.  This screen has no
 * API surface — it's a static grid of feature tiles — so the
 * primary regressions to lock down are: (a) the grid renders, (b)
 * the back button calls navigation.goBack, and (c) a tile press
 * routes via navigation.dispatch with the expected screen name.
 */

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockDispatch = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
    dispatch: mockDispatch,
  }),
  useRoute: () => ({ params: {} }),
  CommonActions: {
    navigate: (cfg) => ({ type: 'NAVIGATE', payload: cfg }),
  },
  StackActions: {
    replace: (name, params) => ({ type: 'REPLACE', payload: { name, params } }),
  },
}));

jest.mock('react-native', () => {
  const React = require('react');
  const View = React.forwardRef(({ children, ...p }, ref) =>
    React.createElement('View', { ...p, ref }, children));
  const Text = React.forwardRef(({ children, ...p }, ref) =>
    React.createElement('Text', { ...p, ref }, children));
  const Image = React.forwardRef((p, ref) =>
    React.createElement('Image', { ...p, ref }));
  const TouchableOpacity = React.forwardRef(({ children, onPress, onLongPress, ...p }, ref) =>
    React.createElement('TouchableOpacity', { ...p, onPress, onLongPress, ref }, children));
  const ScrollView = React.forwardRef(({ children, ...p }, ref) =>
    React.createElement('ScrollView', { ...p, ref }, children));
  const SafeAreaView = React.forwardRef(({ children, ...p }, ref) =>
    React.createElement('SafeAreaView', { ...p, ref }, children));
  const StatusBar = () => null;
  const TextInput = React.forwardRef(({ value, onChangeText, ...p }, ref) =>
    React.createElement('TextInput', { ...p, value, onChangeText, ref }));
  const ActivityIndicator = (p) => React.createElement('ActivityIndicator', p);
  const FlatList = React.forwardRef(({ data, renderItem, ListEmptyComponent, ListFooterComponent, ListHeaderComponent, ...p }, ref) => {
    if (!data || data.length === 0) {
      return React.createElement('FlatList', { ...p, ref },
        ListHeaderComponent || null,
        ListEmptyComponent ? React.createElement('Empty', null, ListEmptyComponent) : null);
    }
    return React.createElement('FlatList', { ...p, ref },
      ListHeaderComponent || null,
      data.map((item, index) => renderItem({ item, index })),
      ListFooterComponent || null);
  });
  const RefreshControl = React.forwardRef((p, ref) =>
    React.createElement('RefreshControl', { ...p, ref }));
  const Modal = React.forwardRef(({ children, visible, ...p }, ref) =>
    visible ? React.createElement('Modal', { ...p, ref }, children) : null);
  const Pressable = React.forwardRef(({ children, ...p }, ref) =>
    React.createElement('Pressable', { ...p, ref }, children));
  const Easing = { bezier: () => () => 0, linear: () => 0, in: (f) => f, out: (f) => f, inOut: (f) => f };
  return {
    StyleSheet: { create: (s) => s, flatten: (s) => s, hairlineWidth: 1 },
    View, Text, Image, TouchableOpacity, ScrollView, SafeAreaView,
    StatusBar, TextInput, FlatList, RefreshControl, Modal, Pressable,
    ActivityIndicator, Easing,
    Alert: { alert: jest.fn() },
    Linking: { openURL: jest.fn(() => Promise.resolve()) },
    Share: { share: jest.fn(() => Promise.resolve({ action: 'sharedAction' })) },
    Dimensions: { get: () => ({ width: 360, height: 640 }) },
    NativeModules: {},
    Platform: { OS: 'ios', select: (obj) => obj.ios || obj.default },
    DeviceEventEmitter: { addListener: () => ({ remove: () => {} }), emit: () => {} },
    NativeEventEmitter: function NativeEventEmitter() {
      return { addListener: () => ({ remove: () => {} }), removeAllListeners: () => {} };
    },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Animated: {
      View: View,
      Text: Text,
      Value: function () { this.setValue = () => {}; this.interpolate = () => 0; },
      timing: () => ({ start: (cb) => cb && cb({ finished: true }) }),
      spring: () => ({ start: (cb) => cb && cb({ finished: true }) }),
      sequence: () => ({ start: (cb) => cb && cb({ finished: true }) }),
      parallel: () => ({ start: (cb) => cb && cb({ finished: true }) }),
      loop: () => ({ start: () => {} }),
      createAnimatedComponent: (c) => c,
    },
  };
});

jest.mock('react-native-animatable', () => {
  const RealReact = require('react');
  const passthrough = (tag) =>
    RealReact.forwardRef(({ children, animation, delay, duration, iterationCount, easing, useNativeDriver, ...rest }, ref) =>
      RealReact.createElement(tag, { ...rest, ref }, children));
  const View = passthrough('Animatable.View');
  const Text = passthrough('Animatable.Text');
  const Image = passthrough('Animatable.Image');
  return { __esModule: true, View, Text, Image,
    createAnimatableComponent: passthrough,
    default: { View, Text, Image, createAnimatableComponent: passthrough } };
});

const mockIcon = (name) => {
  const React = require('react');
  const Icon = (props) => React.createElement(name, props);
  Icon.getImageSource = () => Promise.resolve({});
  Icon.loadFont = () => Promise.resolve();
  return Icon;
};
// The iOS jest setup has no safe-area mock (the RN repo's setup does).
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('react-native-vector-icons/Ionicons', () => mockIcon('Ionicons'));
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => mockIcon('MaterialCommunityIcons'));
jest.mock('react-native-vector-icons/MaterialIcons', () => mockIcon('MaterialIcons'));

const React = require('react');
const { create, act } = require('react-test-renderer');

const ScreenModule = require('../js/shared/components/CommunityView/screens/AllFeaturesScreen');
const AllFeaturesScreen = ScreenModule.default;


describe('AllFeaturesScreen on iOS', () => {
  beforeEach(() => { mockDispatch.mockClear(); mockNavigate.mockClear(); });

  test('a tile replaces the grid with the feature, so it does not open inside the overlay', async () => {
    let r;
    await act(async () => { r = create(React.createElement(AllFeaturesScreen)); });
    const touchables = r.root.findAllByType('TouchableOpacity');
    const evolution = touchables.find((t) => t.props.accessibilityLabel === 'Evolution');
    expect(evolution).toBeDefined();
    await act(async () => { evolution.props.onPress(); });
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toEqual({
      type: 'REPLACE', payload: { name: 'AgentEvolution', params: undefined },
    });
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(() => { r.unmount(); });
  });
});
