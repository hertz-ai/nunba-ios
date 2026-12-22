import React, { useState, useEffect, useCallback, useRef } from 'react';
import { NativeModules, FlatList, DeviceEventEmitter, Animated, StyleSheet, View, TouchableOpacity, Text, InteractionManager, RefreshControl } from 'react-native';

// #413 root-cause fix (2026-06-16): pull OnboardingModule out of the render
// scope.  Previously `const { OnboardingModule } = NativeModules;` ran on
// EVERY render, producing a new module reference each time, which caused
// `fetchPosts` + `getTheme` useCallbacks to invalidate, which re-fired the
// useEffect at line 139, which re-queued a native `getAllPosts` bridge
// call.  Stacking native bridge work blocked the JS thread for ~4s after
// any tap.  NativeModules.OnboardingModule is a singleton — capture once.
const OnboardingModule_singleton = NativeModules.OnboardingModule;
import Post from '../Post';
import FeedHeader from '../FeedHeader';
import useThemeStore from '../../../../colorThemeZustand';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getCommunityPosts, deleteCommunityPost } from '../../../../../ios/services/communityFeedApi';
import {
  widthPercentageToDP as wp,
  heightPercentageToDP as hp,
} from 'react-native-responsive-screen';
import { colors, borderRadius, shadows, fontSize, fontWeight, spacing } from '../../../../theme/colors';
import _ from 'lodash';

// UX-AUDIT 2026-05-20 REDESIGN-R3: NunbaHero discoverability.
// Previously the NunbaHero card was only reachable by drilling into
// the Inbox tab — 2-3 hops from app launch. Material-first design
// surfaces the primary action via a FAB anchored to the home Feed
// itself. Tapping the FAB navigates to the same ConversationHistory
// route the InboxScreen header uses, so there is exactly ONE path
// to the morphable Nunba agent (no parallel route).
// 200ms tap debounce — prevents double-fire when the tap lands on the
// edge of the FAB during a list-scroll deceleration. Without it, fast
// taps were navigating twice and stacking duplicate ConversationHistory
// screens on the navigation stack.
const NunbaFab = ({ onPress }) => {
  const lastTapRef = useRef(0);
  const handle = useCallback(() => {
    const now = Date.now();
    if (now - lastTapRef.current < 250) return;
    lastTapRef.current = now;
    onPress && onPress();
  }, [onPress]);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel="Open chat with Nunba"
      accessibilityHint="Opens your default chat — the agent morphs to match what you need"
      onPress={handle}
      activeOpacity={0.85}
      hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
      style={fabStyles.fab}
      testID="NunbaFab"
    >
      <View style={fabStyles.fabInner}>
        <Text style={fabStyles.fabMark}>N</Text>
      </View>
    </TouchableOpacity>
  );
};

const Feed = () => {
  const initialState = [];
  const initialMap = new Map(initialState.map(item => [item.id, item]));
  const [postsMap, setPostsMap] = useState(initialMap);
  const [pageNumber, setPageNumber] = useState(1);
  // #413: use the stable singleton captured at module load, not a fresh
  // destructure on every render.
  const OnboardingModule = OnboardingModule_singleton;
  const { theme, setTheme } = useThemeStore();
  const [isBottomSheetOpen, setIsBottomSheetOpen] = useState(false);
  const [userId, setUserId] = useState(null);
  const [selectedPost, setSelectedPost] = useState(null);
  const navigation = useNavigation();
  // The feed FlatList fills the screen from y=0, so its header (greeting +
  // top icons) renders behind the iPhone status bar / notch and the icons
  // can't be tapped. Inset the content by the safe-area top to clear it.
  const insets = useSafeAreaInsets();
  const translateY = useRef(new Animated.Value(500)).current;
  const [postUserID, setPostUserId] = useState();
  // #462 (2026-06-22): pull-to-refresh state.  The Feed FlatList shipped
  // without any onRefresh/RefreshControl, so the standard swipe-down
  // gesture silently no-op'd — users expected the feed to reload but it
  // just over-scrolled and snapped back.  Now: tug → spinner → re-fetch
  // page 1 → fresh posts arrive via the AddPostKey native broadcast.
  const [refreshing, setRefreshing] = useState(false);
  const refreshTimerRef = useRef(null);


  // iOS port of Android's native getAllPosts: hit the same get-posts backend
  // over HTTP (shared JS service) and merge the page into postsMap. Android
  // emitted each row as an 'AddPostKey' event; here we set state directly.
  const fetchPosts = useCallback(async (page) => {
    try {
      const posts = await getCommunityPosts({
        pageNumber: page,
        numRows: 10,
        userId: userId ?? 0,
      });
      if (!posts.length) {
        return;
      }
      setPostsMap((prevPostsMap) => {
        const updatedPostsMap = new Map(prevPostsMap);
        posts.forEach((p) => updatedPostsMap.set(p.id, p));
        return updatedPostsMap;
      });
    } catch (error) {
      console.error('Error fetching posts:', error?.message || error);
    }
  }, [userId]);

  // #462: triggered by the FlatList swipe-down gesture.  Clears the
  // post cache, re-requests page 1 from the native bridge, and shows
  // a spinner for up to 1.5s while the AddPostKey emits stream new
  // entries back into postsMap.  Auto-clears if the native call hangs.
  const handleRefresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    setPostsMap(new Map());
    setPageNumber(1);
    fetchPostsRef.current(1);
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      setRefreshing(false);
      refreshTimerRef.current = null;
    }, 1500);
  }, [refreshing]);

  useEffect(() => () => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
  }, []);

  // #413: previously this depended on [postsMap, fetchPosts] — every new
  // post arriving rebuilt the postsMap (new Map identity), tearing down
  // + re-registering BOTH DeviceEventEmitter listeners on every receive.
  // Use a ref for the latest postsMap so the listener identity stays
  // stable for the lifetime of the screen.  Mount-time only.
  const postsMapRef = useRef(postsMap);
  useEffect(() => { postsMapRef.current = postsMap; }, [postsMap]);
  const fetchPostsRef = useRef(fetchPosts);
  useEffect(() => { fetchPostsRef.current = fetchPosts; }, [fetchPosts]);

  useEffect(() => {
    const broadcastReceiver = (intent) => {
      try {
        const parsedIntentData = JSON.parse(intent.AddPostKey);
        if (!postsMapRef.current.has(parsedIntentData.id)) {
          setPostsMap((prevPostsMap) => {
            const updatedPostsMap = new Map(prevPostsMap);
            updatedPostsMap.set(parsedIntentData.id, parsedIntentData);
            return updatedPostsMap;
          });
        }
      } catch (error) {
        if (typeof OnboardingModule?.getTheme === 'function') {
          OnboardingModule.getTheme((fetchedTheme) => {
            setTheme(fetchedTheme);
          });
        }
        console.error('Error parsing AddPostKey intent:', error);
      }
    };

    const addPostSub = DeviceEventEmitter.addListener('AddPostKey', broadcastReceiver);
    const postAddedSub = DeviceEventEmitter.addListener('PostAdded', () => {
      setPageNumber(1);
      fetchPostsRef.current(1);
    });

    return () => {
      addPostSub?.remove?.();
      postAddedSub?.remove?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const fetchUserData = async () => {
      try {
        OnboardingModule.getUser_id((userId) => {
          setUserId(userId);
        });
      } catch (error) {
        console.error('Error fetching user data:', error);
      }
    };

    fetchUserData();
  }, []);

  const getTheme = useCallback(() => {
    // getTheme is an Android-native method with no iOS counterpart; calling it
    // unguarded threw "getTheme is not a function" and crashed MainScreen.
    // Guard it — without a native theme we keep the theme store's default.
    if (typeof OnboardingModule?.getTheme !== 'function') {
      return;
    }
    OnboardingModule.getTheme((fetchedTheme) => {
      if (theme !== fetchedTheme) {
        setTheme(fetchedTheme);
      }
    });
  }, [theme, setTheme, OnboardingModule]);

  const toggleBottomSheet = (post) => {
    setSelectedPost(post);
    setPostUserId(post.userID);
    setIsBottomSheetOpen(!isBottomSheetOpen)
  };
 
  const closeBottomSheet = () => {
    Animated.timing(translateY, {
      toValue: 1,
      duration: 300,
      useNativeDriver: true,
    }).start(() => {
      setIsBottomSheetOpen(false);
    });
  };

  // #413: mount-time only.  Previously [fetchPosts, getTheme] deps caused
  // the native getAllPosts + getTheme bridge calls to refire on every
  // tap-induced render of the parent — the heart of the 4s nav stall.
  // Mount once; later pages are driven by the pageNumber effect below.
  // Defer the boot work past the interaction so the first paint + any
  // pending tap gesture gets the JS thread first.
  useEffect(() => {
    const handle = InteractionManager.runAfterInteractions(() => {
      getTheme();
      fetchPosts(pageNumber);
    });
    return () => { try { handle?.cancel?.(); } catch (_) {} };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pageNumber > 1) {
      fetchPosts(pageNumber);
    }
  }, [pageNumber]);

  const loadMorePosts = useCallback(() => {
    setPageNumber(prevPageNumber => prevPageNumber + 1);
  }, []);

  const deletePost = (postId, reason) => {
    // iOS port of Android's native deletePost — same delete_post backend
    // over HTTP. Fire-and-forget; the local removal below updates the UI.
    deleteCommunityPost(postId, reason).catch((error) =>
      console.error('Error deleting post:', error?.message || error),
    );
    closeBottomSheet();
    setPostsMap(prevPostsMap => {
      const updatedPostsMap = new Map(prevPostsMap);
      updatedPostsMap.delete(postId);
      return updatedPostsMap;
    });
  };

  const deletePostHandler = () => {
    if (selectedPost) {
      closeBottomSheet();
      deletePost(selectedPost.id, null);
    }

  };

  const navigateToReportScreen = () => {
    if (selectedPost) {
      navigation.navigate('Report', { post_id: String(selectedPost.id), deletePost });
      closeBottomSheet();
    }
  };
  const blockUser = async () => {
    setIsBottomSheetOpen(false)

    const url = 'https://mailer.hertzai.com/block_user';
    const payload = {
      user_id: userId,
      block_user_id: selectedPost.userID,
      type_of_activity: 'Block',
      scope: 'Post'
    };

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const responseJson = await response.json();
     // console.log(responseJson, 'this id block');
      setPageNumber(1);  
      fetchPosts(1); 
     
    


    } catch (error) {
      console.error(error);
      Alert.alert('Error', 'Failed to block user');
    }
  };



  const data = Array.from(postsMap.values()).sort((a, b) => b.id - a.id)

  // R3 — opens the same ConversationHistory route the InboxScreen
  // NunbaHeroCard uses. Same destination, surfaced higher in the
  // navigation tree.
  const openNunba = () => {
    try {
      navigation.navigate('ConversationHistory', {
        conversation_id: 'nunba',
        agent: 'nunba',
        kind: 'agent',
        peer: { name: 'Nunba', handle: 'nunba', is_agent: true },
      });
    } catch (_) { /* silent — route may not be registered in older builds */ }
  };

  return (
    <>
      <FlatList
        data={data}
        renderItem={({ item }) => <Post openBottomSheet={() => toggleBottomSheet(item)} post={item} deletePost={deletePost}  />}
        keyExtractor={item => item.id.toString()}
        ListHeaderComponent={<FeedHeader />}
        // paddingTop clears the status bar / notch so the header icons are
        // tappable. 170 = NunbaFab (60) + bottom: 90 + 20 breathing room —
        // without it the last post hides behind the FAB / bottom-nav.
        contentContainerStyle={{ paddingTop: insets.top, paddingBottom: 170 }}
        showsVerticalScrollIndicator={false}
        onEndReached={loadMorePosts}
        onEndReachedThreshold={0.7}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.surfaceBase}
          />
        }
      />
      <NunbaFab onPress={openNunba} />
      {isBottomSheetOpen && <Animated.View style={[styles.bottomSheet]}>
        {selectedPost && (userId === 1 || userId === 10202 || userId === Number(String(postUserID).split("'").join(''))) && (
          <TouchableOpacity onPress={deletePostHandler} style={styles.dropdownOption}>
            <Text style={styles.dropdownOptionText}>Delete</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity onPress={navigateToReportScreen} style={styles.dropdownOption}>
          <Text style={styles.dropdownOptionText}>Report</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={blockUser} style={styles.dropdownOption}>
          <Text style={styles.dropdownOptionText}>Block User</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={navigateToReportScreen} style={styles.dropdownOption}>
          <Text style={styles.dropdownOptionText}>Block post</Text>
        </TouchableOpacity>
      </Animated.View>}
    </>
  );
};

const styles = StyleSheet.create({
  bottomSheet: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: colors.card,
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    padding: spacing.md,
    minHeight: 200,
    maxHeight: 800,
    zIndex: 10,
    ...shadows.lg,
  },
  dropdownOption: {
    display: 'flex',
    margin: hp('1%'),
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: wp('1%'),
    paddingVertical: hp('1%'),
  },
  dropdownOptionText: {
    fontSize: fontSize.md,
    textAlign: 'center',
    color: colors.textPrimary,
    fontWeight: fontWeight.medium,
  },
});

// R3 — FAB sits above the bottom-nav (which lives in the parent
// BottomNavigationActivity) so the touch target never overlaps a
// system gesture inset.
const fabStyles = StyleSheet.create({
  fab: {
    position: 'absolute',
    right: 20,
    // bottom was 24 — clipped half-behind the Java bottom-nav strip
    // because the React Feed sits ABOVE that strip. 90 clears the
    // 56dp Material bottom-nav + the gesture-handle safe area on
    // tablets, while keeping the FAB comfortably in the visible feed
    // area. User-reported 2026-06-03: "chat history half assed
    // half visible button".
    bottom: 90,
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.accent || '#6C63FF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#6C63FF',
    shadowOpacity: 0.45,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 12,
    // zIndex bumped to 100 so the FAB renders above the feed FlatList
    // and any post-card overlays without exception.
    zIndex: 100,
  },
  fabInner: {
    width: 60, height: 60, borderRadius: 30,
    alignItems: 'center', justifyContent: 'center',
  },
  fabMark: {
    color: '#0E1114',
    fontSize: 26,
    fontWeight: '800',
  },
});

export default Feed;
