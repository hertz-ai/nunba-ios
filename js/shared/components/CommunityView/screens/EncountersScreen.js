import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  StatusBar,
  RefreshControl,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  widthPercentageToDP as wp,
  heightPercentageToDP as hp,
} from 'react-native-responsive-screen';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { colors as themeColors } from '../../../theme/colors';
import useEncounterStore from '../../../encounterStore';

// Instagram-style tri-color gradient used for active affordances on
// AMOLED canvas.  Dynamic require so jest + builds without the native
// gradient module still render (StoryRing uses the same pattern).
let LinearGradient = null;
try {
  // eslint-disable-next-line global-require
  LinearGradient = require('react-native-linear-gradient').default;
} catch (_e) {
  LinearGradient = null;
}
const INSTA = themeColors.gradientInstagram;
import useLocationPing from '../../../hooks/useLocationPing';
import { encountersApi, authApi, conversationsApi } from '../../../services/socialApi';
import ProximityBanner from '../components/Encounters/ProximityBanner';
import ProximityMatchCard from '../components/Encounters/ProximityMatchCard';
import MissedConnectionCard from '../components/Encounters/MissedConnectionCard';
import EncounterCard from '../components/Encounters/EncounterCard';
import DiscoverableTogglePanel from '../components/Encounters/DiscoverableTogglePanel';
import BleMatchCard from '../components/Encounters/BleMatchCard';
import IcebreakerDraftSheet from '../components/Encounters/IcebreakerDraftSheet';
import LocationSettingsToggle from '../components/Encounters/LocationSettingsToggle';
import ContextBridge from '../components/ContextBridge';
import { bleEncounterApi } from '../../../services/socialApi';
import RadarPulse from '../../shared/RadarPulse';

// BLE Matches added at index 4 (end) so existing index logic for
// activeTab === 1, 2, 3 (Missed/Discovery/My Posts) is unchanged.
// Labels are intentionally SHORT so 4 tabs (5 in dev) fit on phone
// width without numberOfLines={1} truncation.  Web SPA keeps the
// long names; mobile chrome is tighter (1440px @ 600dpi shows
// "Missed Co…" with the full strings).
const TABS = ['Nearby', 'Missed', 'Discovery', 'My Posts', 'Mutuals'];
const RADIUS_OPTIONS = [
  { label: '100m', value: 100 },
  { label: '500m', value: 500 },
  { label: '1km', value: 1000 },
  { label: '5km', value: 5000 },
];

const EncountersScreen = () => {
  const navigation = useNavigation();
  const [activeTab, setActiveTab] = useState(0);
  const [viewMode, setViewMode] = useState('list'); // 'list' or 'map'
  const [discoverySuggestions, setDiscoverySuggestions] = useState([]);
  const [bleMatches, setBleMatches] = useState([]);
  const [icebreakerMatch, setIcebreakerMatch] = useState(null);

  const {
    isTracking,
    lat,
    lon,
    nearbyCount,
    matches,
    startTracking,
    stopTracking,
  } = useLocationPing();

  const expCtx = null;
  const challengeCtx = null;

  const missedConnections = useEncounterStore((s) => s.missedConnections);
  const myMissedConnections = useEncounterStore((s) => s.myMissedConnections);
  const radius = useEncounterStore((s) => s.radius);
  const setRadius = useEncounterStore((s) => s.setRadius);
  const setMissedConnections = useEncounterStore((s) => s.setMissedConnections);
  const setMyMissedConnections = useEncounterStore((s) => s.setMyMissedConnections);

  const fetchMissedConnections = useCallback(async () => {
    if (lat && lon) {
      try {
        const result = await encountersApi.searchMissed({ lat, lon, radius });
        if (result && Array.isArray(result.results)) {
          setMissedConnections(result.results);
        }
      } catch (e) {
        console.warn('Failed to fetch missed connections:', e.message);
      }
    }
  }, [lat, lon, radius, setMissedConnections]);

  const fetchMyMissedConnections = useCallback(async () => {
    try {
      const result = await encountersApi.myMissed();
      if (result && Array.isArray(result.results)) {
        setMyMissedConnections(result.results);
      }
    } catch (e) {
      console.warn('Failed to fetch my missed connections:', e.message);
    }
  }, [setMyMissedConnections]);

  const fetchDiscoverySuggestions = useCallback(async () => {
    try {
      const result = await encountersApi.suggestions();
      // Backend returns {success, data:[...]} via _ok() in
      // HARTOS api_gamification.py:684 — same shape the web SPA's
      // EncountersPage.js:86 reads (res.data || []).
      const list = Array.isArray(result?.data) ? result.data : [];
      setDiscoverySuggestions(list);
    } catch (e) {
      console.warn('Failed to fetch discovery suggestions:', e.message);
    }
  }, []);

  const fetchBleMatches = useCallback(async () => {
    try {
      const result = await bleEncounterApi.listMatches();
      // PRODUCT_MAP J204 — server returns {success, data: {matches:[...]}}.
      // Defensive: also accept a bare array if a future server emits one.
      const data = result?.data;
      const list = Array.isArray(data?.matches)
        ? data.matches
        : Array.isArray(data)
          ? data
          : [];
      setBleMatches(list);
    } catch (e) {
      console.warn('Failed to fetch BLE matches:', e.message);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 1) {
      fetchMissedConnections();
    } else if (activeTab === 2) {
      // Discovery suggestions now ship in all builds — gate removed
      // 2026-05-20 after the "Coming Soon" placeholder was flagged as
      // shipping-invisible.  Server returns [] when feature flag is
      // off so prod stays safe; ListEmptyComponent renders the
      // "No Suggestions Yet" empty-state in that case.
      fetchDiscoverySuggestions();
    } else if (activeTab === 3) {
      fetchMyMissedConnections();
    } else if (activeTab === 4) {
      fetchBleMatches();
    }
  }, [
    activeTab,
    fetchMissedConnections,
    fetchDiscoverySuggestions,
    fetchBleMatches,
    fetchMyMissedConnections,
  ]);

  // #463 (2026-06-22): pull-to-refresh wired across all 5 tabs.  The
  // EncountersScreen has 5 distinct fetchers, one per tab — dispatch
  // the right one based on activeTab.  Each tab's FlatList shares the
  // same `refreshing` state + handler.
  const [refreshing, setRefreshing] = useState(false);
  const refreshTimerRef = useRef(null);
  const handleRefresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    if (activeTab === 0) {
      // Tab 0 = proximity matches, owned by useEncounterStore via BLE.
      // No direct fetcher; pulse the BLE list as a best-effort proxy.
      fetchBleMatches();
    } else if (activeTab === 1) {
      fetchMissedConnections();
    } else if (activeTab === 2) {
      fetchDiscoverySuggestions();
    } else if (activeTab === 3) {
      fetchMyMissedConnections();
    } else if (activeTab === 4) {
      fetchBleMatches();
    }
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      setRefreshing(false);
      refreshTimerRef.current = null;
    }, 1500);
  }, [
    refreshing,
    activeTab,
    fetchMissedConnections,
    fetchDiscoverySuggestions,
    fetchBleMatches,
    fetchMyMissedConnections,
  ]);
  useEffect(() => () => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
  }, []);

  const handleReveal = useCallback(async (matchId) => {
    // socialApi returns the {success, data} envelope instead of throwing on
    // HTTP errors, so a rejected reveal used to vanish silently and the card
    // only changed on the next 15 s poll.
    const result = await encountersApi
      .revealMatch(matchId)
      .catch((e) => ({ success: false, error: e.message }));
    if (result?.success) {
      if (result.data) {
        const { matches, setMatches } = useEncounterStore.getState();
        setMatches(matches.map((m) => (m.id === matchId ? { ...m, ...result.data } : m)));
      }
    } else {
      Alert.alert("Couldn't reveal", result?.error || 'Please try again.');
    }
  }, []);

  // The HARTOS user id (not the Hevolve numeric id in currentUser) -- a
  // matched card needs it to tell which side of the match is the viewer.
  const [socialUserId, setSocialUserId] = useState(null);
  useEffect(() => {
    let cancelled = false;
    authApi
      .me()
      .then((r) => { if (!cancelled && r?.data?.id) setSocialUserId(r.data.id); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const handleMissedPress = useCallback(
    (item) => {
      navigation.navigate('MissedConnectionDetail', { missedId: item.id });
    },
    [navigation],
  );

  const handleAcceptDiscovery = useCallback(async (encounter) => {
    if (!encounter?.id) return;
    try {
      await encountersApi.acknowledge(encounter.id);
    } catch (e) {
      console.warn('Acknowledge failed:', e.message);
    }
    setDiscoverySuggestions((prev) =>
      prev.filter((item) => item.id !== encounter.id),
    );
  }, []);

  const handleSkipDiscovery = useCallback((encounter) => {
    if (!encounter?.id) return;
    setDiscoverySuggestions((prev) =>
      prev.filter((item) => item.id !== encounter.id),
    );
  }, []);

  // PRODUCT_MAP J207-J210 — "Break the ice": open the icebreaker draft
  // modal for a BLE match or a GPS match.  IcebreakerDraftSheet (mounted
  // once below) handles the draft → review → send/decline state machine;
  // `kind` tells the server which match table the id belongs to.
  const handleSendIcebreaker = useCallback((match) => {
    if (!match?.id) return;
    setIcebreakerMatch({ ...match, kind: 'ble' });
  }, []);

  const handleBreakTheIce = useCallback((match, name, otherId) => {
    if (!match?.id) return;
    setIcebreakerMatch({
      ...match, kind: 'proximity', peerName: name || undefined, peerId: otherId || null,
    });
  }, []);

  // Main's Start Chat, kept for a backend that has no GPS icebreakers yet
  // (it answers the draft 404): a plain DM with the other person.  The
  // server dedups (kind='dm', members), so tapping again reopens the thread.
  const handleIcebreakerUnavailable = useCallback(
    async (match) => {
      setIcebreakerMatch(null);
      if (!match?.peerId) {
        Alert.alert("Couldn't start chat", 'Please try again in a moment.');
        return;
      }
      const res = await conversationsApi
        .create({ kind: 'dm', member_ids: [match.peerId] })
        .catch((e) => ({ success: false, error: e.message }));
      const convId = res?.data?.id || res?.data?.conversation_id;
      if (res?.success && convId) {
        navigation.navigate('DirectChat', { conversation_id: convId, name: match.peerName });
      } else {
        Alert.alert("Couldn't start chat", res?.error || 'Please try again.');
      }
    },
    [navigation],
  );

  const openIcebreakerChat = useCallback(
    (convId, name) => {
      setIcebreakerMatch(null);
      navigation.navigate('DirectChat', { conversation_id: convId, name });
    },
    [navigation],
  );

  // After a send, refetch so the BleMatchCard 'sent' chips update, and
  // open the DM the approved text landed in -- the reply comes there.
  const handleIcebreakerSent = useCallback(
    (match, convId) => {
      fetchBleMatches();
      if (convId) openIcebreakerChat(convId, match?.peerName);
    },
    [fetchBleMatches, openIcebreakerChat],
  );

  const handleIcebreakerOpenChat = useCallback(
    (convId) => openIcebreakerChat(convId, icebreakerMatch?.peerName),
    [openIcebreakerChat, icebreakerMatch],
  );

  const handleIcebreakerClose = useCallback(() => {
    setIcebreakerMatch(null);
  }, []);

  // J211 — Hide-from-map placeholder.  Server endpoint not yet
  // exposed; this is a UI-only optimistic hide for now.  Tracked as
  // a separate gap (no ledger task yet — file when needed).
  const handleHideMatch = useCallback((match) => {
    if (!match?.id) return;
    setBleMatches((prev) => prev.filter((m) => m.id !== match.id));
  }, []);

  const renderNearbyTab = () => (
    <View style={styles.tabContent}>
      {/* UX-AUDIT 2026-05-18: LocationSettingsToggle (small inline
          toggle + privacy blurb) only renders when actively tracking.
          When tracking is OFF, the big centered empty-state below
          (icon + "Location Sharing is Off" + Enable Location CTA)
          already communicates the state — the small toggle was
          duplicating the same signal and pushing the CTA below the
          fold. */}
      {isTracking ? (
        <>
          <LocationSettingsToggle />
          {/* UX-AUDIT 2026-05-19 P8 wire: RadarPulse during scan
              (nearbyCount === 0) so users see the app is actively
              looking, not frozen.  Hides once first match arrives. */}
          {nearbyCount === 0 ? (
            <View style={{ alignItems: 'center', paddingVertical: hp('4%') }}>
              <RadarPulse active size={180} />
            </View>
          ) : null}
          <ProximityBanner nearbyCount={nearbyCount} isScanning={nearbyCount === 0} />
          {/* Context bridge: matched interests → Experiments */}
          {expCtx?.userTopIntent && matches.length > 0 && (
            <ContextBridge
              variant="inline"
              targetScreen="ExperimentDiscovery"
              params={{ intentFilter: expCtx.userTopIntent }}
              icon="flask"
              iconType="community"
              color="#7C4DFF"
              title={`${matches.length} matched interested in ${expCtx.userTopIntent}`}
              subtitle="Explore thought experiments together"
            />
          )}
          {/* Context bridge: active challenge */}
          {challengeCtx?.activeCount > 0 && (
            <ContextBridge
              variant="banner"
              targetScreen="Challenges"
              icon="flag-checkered"
              iconType="community"
              color="#EF4444"
              title={`${challengeCtx.activeCount} active challenge${challengeCtx.activeCount !== 1 ? 's' : ''}`}
              subtitle={challengeCtx.endingSoonCount > 0 ? `${challengeCtx.endingSoonCount} ending soon` : 'Keep going'}
            />
          )}
          <FlatList
            data={matches}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
            keyExtractor={(item, index) => item.id?.toString() || `proximity-${index}`}
            renderItem={({ item }) => (
              <ProximityMatchCard
                match={item}
                currentUserId={socialUserId}
                onReveal={handleReveal}
                onBreakTheIce={handleBreakTheIce}
              />
            )}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              <>
                <Text style={styles.emptyText}>
                  No proximity matches yet. Keep exploring!
                </Text>
                <ContextBridge
                  variant="inline"
                  targetScreen="ExperimentDiscovery"
                  icon="flask"
                  iconType="community"
                  color="#7C4DFF"
                  title="Explore thought experiments"
                  subtitle="While waiting, discover trending ideas"
                />
              </>
            }
          />
        </>
      ) : (
        <View style={styles.disabledContainer}>
          <MaterialIcons name="location-off" size={64} color="#555" />
          <Text style={styles.disabledTitle}>Location Sharing is Off</Text>
          <Text style={styles.disabledText}>
            Enable location sharing to discover people nearby and get proximity
            matches in real-time.
          </Text>
          <TouchableOpacity style={styles.enableButtonShadow} onPress={startTracking} activeOpacity={0.85}>
            {LinearGradient ? (
              <LinearGradient
                colors={INSTA}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.enableButton}
              >
                <MaterialIcons name="my-location" size={20} color="#FFFFFF" />
                {/* #412 batch fix: button text was wrapping mid-word
                    ("Enabl/e Loc") on Samsung S23 because the button has
                    horizontal padding wp('7%') and the Text refused to
                    shrink.  Locking to one line + adjustsFontSizeToFit
                    keeps the CTA on one line at all phone widths. */}
                <Text
                  style={styles.enableButtonText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}>
                  Enable Location
                </Text>
              </LinearGradient>
            ) : (
              <View style={[styles.enableButton, { backgroundColor: INSTA[1] }]}>
                <MaterialIcons name="my-location" size={20} color="#FFFFFF" />
                {/* #412 batch fix: button text was wrapping mid-word
                    ("Enabl/e Loc") on Samsung S23 because the button has
                    horizontal padding wp('7%') and the Text refused to
                    shrink.  Locking to one line + adjustsFontSizeToFit
                    keeps the CTA on one line at all phone widths. */}
                <Text
                  style={styles.enableButtonText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}>
                  Enable Location
                </Text>
              </View>
            )}
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  const renderMissedTab = () => (
    <View style={styles.tabContent}>
      <View style={styles.missedHeader}>
        <View style={styles.viewToggle}>
          <TouchableOpacity
            style={[styles.viewToggleBtn, viewMode === 'list' && styles.viewToggleActive]}
            onPress={() => setViewMode('list')}
          >
            <MaterialIcons name="view-list" size={22} color={viewMode === 'list' ? '#6C63FF' : '#888'} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.viewToggleBtn, viewMode === 'map' && styles.viewToggleActive]}
            onPress={() => {
              navigation.navigate('MissedConnectionsMap');
            }}
          >
            <MaterialIcons name="map" size={22} color={viewMode === 'map' ? '#6C63FF' : '#888'} />
          </TouchableOpacity>
        </View>
      </View>
      <View style={styles.radiusRow}>
        {RADIUS_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt.value}
            style={[styles.radiusChip, radius === opt.value && styles.radiusChipActive]}
            onPress={() => setRadius(opt.value)}
          >
            <Text
              style={[
                styles.radiusChipText,
                radius === opt.value && styles.radiusChipTextActive,
              ]}
            >
              {opt.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      <FlatList
        data={missedConnections}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        keyExtractor={(item, index) => item.id?.toString() || `missed-${index}`}
        renderItem={({ item }) => (
          <MissedConnectionCard item={item} onPress={() => handleMissedPress(item)} />
        )}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            No missed connections found nearby. Try expanding the radius.
          </Text>
        }
      />
      <TouchableOpacity
        style={styles.fab}
        onPress={() => navigation.navigate('CreateMissedConnection')}
        activeOpacity={0.85}
      >
        {LinearGradient ? (
          <LinearGradient
            colors={INSTA}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.fabGradient}
          >
            <MaterialIcons name="add" size={28} color="#FFFFFF" />
          </LinearGradient>
        ) : (
          <View style={[styles.fabGradient, { backgroundColor: INSTA[1] }]}>
            <MaterialIcons name="add" size={28} color="#FFFFFF" />
          </View>
        )}
      </TouchableOpacity>
    </View>
  );

  const renderDiscoveryTab = () => {
    // Production builds show the "Coming Soon" placeholder from the
    // pre-7b818ec7 era until product greenlights live rollout
    // (orchestrator a73b4a29 product-owner verdict).  __DEV__ is
    // React Native's canonical dev-vs-prod flag — Metro sets it to
    // true for `react-native start` / dev / staging builds and
    // false for production releases.
    // TODO(2026-Q3): remove this gate after product greenlight;
    // cleanup tracked in ledger #444.
    /* istanbul ignore next — production-only "Coming Soon" gate; __DEV__ is true in jest, branch unreachable in tests */
    if (!__DEV__) {
      return (
        <View style={styles.tabContent}>
          <View style={styles.disabledContainer}>
            <Ionicons name="sparkles-outline" size={64} color="#555" />
            <Text style={styles.disabledTitle}>Coming Soon</Text>
            <Text style={styles.disabledText}>
              Digital encounter suggestions based on your interests and
              activity.
            </Text>
          </View>
        </View>
      );
    }
    return (
      <View style={styles.tabContent}>
        <FlatList
          data={discoverySuggestions}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
          keyExtractor={(item, index) =>
            item.id?.toString() || `discovery-${index}`
          }
          renderItem={({ item }) => (
            <EncounterCard
              encounter={item}
              onAccept={handleAcceptDiscovery}
              onSkip={handleSkipDiscovery}
            />
          )}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.disabledContainer}>
              <Ionicons name="sparkles-outline" size={64} color="#555" />
              <Text style={styles.disabledTitle}>No Suggestions Yet</Text>
              <Text style={styles.disabledText}>
                We&apos;ll surface people whose interests align with yours as
                we learn more about your activity.
              </Text>
            </View>
          }
        />
      </View>
    );
  };

  const renderMyPostsTab = () => (
    <View style={styles.tabContent}>
      <FlatList
        data={myMissedConnections}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        keyExtractor={(item, index) => item.id?.toString() || `my-missed-${index}`}
        renderItem={({ item }) => (
          <MissedConnectionCard item={item} onPress={() => handleMissedPress(item)} />
        )}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            You have not posted any missed connections yet.
          </Text>
        }
      />
      <TouchableOpacity
        style={styles.fab}
        onPress={() => navigation.navigate('CreateMissedConnection')}
        activeOpacity={0.85}
      >
        {LinearGradient ? (
          <LinearGradient
            colors={INSTA}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.fabGradient}
          >
            <MaterialIcons name="add" size={28} color="#FFFFFF" />
          </LinearGradient>
        ) : (
          <View style={[styles.fabGradient, { backgroundColor: INSTA[1] }]}>
            <MaterialIcons name="add" size={28} color="#FFFFFF" />
          </View>
        )}
      </TouchableOpacity>
    </View>
  );

  // PRODUCT_MAP J204 — BLE mutual matches list.  Each row triggers
  // the icebreaker draft modal via handleSendIcebreaker.
  const renderBleMatchesTab = () => (
    <View style={styles.tabContent}>
      <FlatList
        data={bleMatches}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        keyExtractor={(item) => item.id?.toString() || Math.random().toString()}
        renderItem={({ item }) => (
          <BleMatchCard
            match={item}
            currentUserId={socialUserId}
            onIcebreaker={handleSendIcebreaker}
            onHide={handleHideMatch}
          />
        )}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.disabledContainer}>
            <Ionicons name="people-outline" size={64} color="#555" />
            <Text style={styles.disabledTitle}>No mutual encounters yet</Text>
            <Text style={styles.disabledText}>
              Turn on Discoverable above and head somewhere with people who
              share your interests. Mutual matches show up here.
            </Text>
          </View>
        }
      />
    </View>
  );

  const renderTabContent = () => {
    switch (activeTab) {
      case 0:
        return renderNearbyTab();
      case 1:
        return renderMissedTab();
      case 2:
        return renderDiscoveryTab();
      case 3:
        return renderMyPostsTab();
      case 4:
        return renderBleMatchesTab();
      /* istanbul ignore next — defensive default; activeTab is constrained to 0-4 by TAB_LABELS, unreachable via UI */
      default:
        return null;
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={themeColors.background} />
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color="#FFF" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Encounters</Text>
        {/* Same 32 px as the back button, so the title stays centred. */}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Privacy settings"
          testID="encounters-privacy"
          onPress={() => navigation.navigate('PrivacySettings')}
          style={styles.headerAction}
        >
          <Ionicons name="shield-checkmark-outline" size={24} color="#FFF" />
        </TouchableOpacity>
      </View>
      {/* BLE consent panel — RN parity for the web SPA's
          DiscoverableTogglePanel (commit 5a705452 / F1 GREENLIT).
          Honors mission anchors: 18+ unchecked default per mount,
          server-authoritative TTL, switch disabled until age claim,
          no surveillance copy.

          UX-AUDIT 2026-05-18: only render on tabs where BLE
          proximity is relevant (Nearby = realtime proximity,
          Mutuals = BLE match list).  On Missed/Discovery/My Posts
          the consent panel was pushing real content below the fold
          for no benefit — the user can't act on BLE consent there. */}
      {(activeTab === 0 || activeTab === 4) && <DiscoverableTogglePanel />}
      <View style={styles.tabBar}>
        {TABS.map((tab, index) => {
          // Discovery tab hidden in production until product greenlight
          // (orchestrator a73b4a29 / ledger #444 / commit 7b818ec7).
          // renderDiscoveryTab below also gates on __DEV__ — keep both
          // so the tab BAR matches the tab CONTENT.
          if (index === 2 && !__DEV__) return null;
          const isActive = activeTab === index;
          return (
            <TouchableOpacity
              key={tab}
              style={styles.tab}
              onPress={() => setActiveTab(index)}
              activeOpacity={0.7}
            >
              <Text
                style={[styles.tabText, isActive && styles.tabTextActive]}
                numberOfLines={1}
              >
                {tab}
              </Text>
              {isActive ? (
                LinearGradient ? (
                  <LinearGradient
                    colors={INSTA}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.tabIndicator}
                  />
                ) : (
                  <View style={[styles.tabIndicator, { backgroundColor: INSTA[1] }]} />
                )
              ) : null}
            </TouchableOpacity>
          );
        })}
      </View>
      {renderTabContent()}
      {/* PRODUCT_MAP J207-J210 — single icebreaker modal mounted at
          screen level (per F2 web architectural choice in commit
          a3398905).  Per-match dismiss filtered by match.id inside
          the modal; cross-match WAMP leak guarded.  WAMP peer-dismiss
          path itself is gated on RN native bridge (#407). */}
      <IcebreakerDraftSheet
        open={!!icebreakerMatch}
        match={icebreakerMatch}
        viewer={null /* TODO: thread current viewer from auth */}
        onClose={handleIcebreakerClose}
        onSent={handleIcebreakerSent}
        onOpenChat={handleIcebreakerOpenChat}
        onUnavailable={handleIcebreakerUnavailable}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: themeColors.background, // AMOLED pure black
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: wp('4%'),
    paddingVertical: hp('1.5%'),
  },
  backButton: {
    padding: 4,
  },
  headerTitle: {
    flex: 1,
    color: themeColors.textPrimary,
    fontSize: wp('5%'),
    fontWeight: '700',
    textAlign: 'center',
  },
  headerAction: {
    padding: 4,
  },
  tabBar: {
    flexDirection: 'row',
    paddingHorizontal: wp('2%'),
    borderBottomWidth: 1,
    borderBottomColor: themeColors.border,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: hp('1.2%'),
    // Indicator is rendered as an absolutely-positioned bar; reserve
    // 3px below the label so the underline never overlaps text.
    paddingBottom: hp('1.2%') + 3,
    position: 'relative',
  },
  tabIndicator: {
    position: 'absolute',
    left: '12%',
    right: '12%',
    bottom: 0,
    height: 3,
    borderRadius: 2,
  },
  tabText: {
    color: themeColors.textSecondary,
    fontSize: wp('3.2%'),
    fontWeight: '500',
  },
  tabTextActive: {
    color: themeColors.textPrimary,
    fontWeight: '700',
  },
  tabContent: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: wp('3%'),
    paddingBottom: hp('10%'),
  },
  disabledContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: wp('10%'),
  },
  disabledTitle: {
    color: themeColors.textPrimary,
    fontSize: wp('5%'),
    fontWeight: '700',
    marginTop: hp('2%'),
    textAlign: 'center',
  },
  disabledText: {
    color: themeColors.textSecondary,
    fontSize: wp('3.5%'),
    marginTop: hp('1%'),
    textAlign: 'center',
    // 2026-06-20: fixed lineHeight (22) was SMALLER than fontSize on
    // tablets (wp('3.5%') ≈ 25 on Xiaomi 1600px-wide @ density 2.25),
    // so lines visually collapsed on top of each other.  Scale
    // lineHeight off fontSize at ~1.45x so it tracks every form
    // factor cleanly.
    lineHeight: wp('3.5%') * 1.45,
  },
  enableButtonShadow: {
    marginTop: hp('3%'),
    borderRadius: 28,
    elevation: 8,
    shadowColor: themeColors.gradientInstagram[1],
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.45,
    shadowRadius: 12,
  },
  enableButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: wp('7%'),
    paddingVertical: hp('1.8%'),
    borderRadius: 28,
  },
  enableButtonText: {
    color: '#FFFFFF',
    fontSize: wp('4%'),
    fontWeight: '700',
    marginLeft: 8,
  },
  emptyText: {
    color: themeColors.textSecondary,
    fontSize: wp('3.5%'),
    textAlign: 'center',
    marginTop: hp('5%'),
    // 2026-06-20: explicit lineHeight so default platform metrics
    // don't collapse multi-line empty-state copy on tablets.
    lineHeight: wp('3.5%') * 1.45,
  },
  missedHeader: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: wp('4%'),
    paddingTop: hp('1%'),
  },
  viewToggle: {
    flexDirection: 'row',
    backgroundColor: themeColors.card,
    borderRadius: 8,
  },
  viewToggleBtn: {
    padding: 8,
    borderRadius: 8,
  },
  viewToggleActive: {
    backgroundColor: themeColors.cardHover,
  },
  radiusRow: {
    flexDirection: 'row',
    paddingHorizontal: wp('4%'),
    paddingVertical: hp('1%'),
    gap: 8,
  },
  radiusChip: {
    paddingHorizontal: wp('3.5%'),
    paddingVertical: hp('0.8%'),
    borderRadius: 16,
    backgroundColor: themeColors.card,
    borderWidth: 1,
    borderColor: themeColors.border,
  },
  radiusChipActive: {
    backgroundColor: 'rgba(253,29,29,0.18)',
    borderColor: themeColors.gradientInstagram[1],
  },
  radiusChipText: {
    color: themeColors.textSecondary,
    fontSize: wp('3%'),
    fontWeight: '500',
  },
  radiusChipTextActive: {
    color: themeColors.gradientInstagram[2],
    fontWeight: '700',
  },
  fab: {
    position: 'absolute',
    right: wp('5%'),
    bottom: hp('10%'),
    width: 56,
    height: 56,
    borderRadius: 28,
    elevation: 10,
    shadowColor: themeColors.gradientInstagram[1],
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 12,
  },
  fabGradient: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default EncountersScreen;
