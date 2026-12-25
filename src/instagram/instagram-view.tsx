import { useFocusEffect, useTheme } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { useFilterSettings } from '@/filters/settings';
import { buildFilterScript } from '@/instagram/filter-script';
import {
  COLORED_PAGE,
  LOGIN_ENDED,
  LOGIN_STARTED,
  PAGE_READY,
  PLAIN_PAGE,
  PROBLEM_PREFIX,
  REELS_ENDED,
  REELS_STARTED,
} from '@/instagram/messages';
import { INSTAGRAM_URL, whereToOpen } from '@/instagram/urls';
import { LimitCover } from '@/screen-time/limit-cover';
import { coverFor } from '@/screen-time/limits';
import { startClock, useOver } from '@/screen-time/store';
import { TextButton } from '@/text-button';
import { BRAND_GREEN, pageBackground } from '@/theme';

/** How long to wait after the last switch before the filters are applied behind the Filters screen. */
const APPLY_DELAY = 1000;
// Without motion if the phone's settings ask for that.
const FADE_OUT = FadeOut.duration(200);

/** Hides what is on the page that is open, but not its background, or shows it again. */
const showPage = (isShown: boolean) =>
  `document.body?.style.setProperty('opacity', '${isShown ? '' : '0'}', 'important'); true;`;

/** Makes any page, also Facebook's, say whether it has a background of its own. */
const CHECK_BACKGROUND = `(() => {
  const isClear = (element) =>
    !element || /^(transparent|rgba\\(.*, 0\\))$/.test(getComputedStyle(element).backgroundColor);
  const isPlain = isClear(document.documentElement) && isClear(document.body);
  window.ReactNativeWebView.postMessage(isPlain ? '${PLAIN_PAGE}' : '${COLORED_PAGE}');
})(); true;`;

/** Stops video and sound on the page, or lets them go on. Does nothing on Facebook's pages. */
const holdMedia = (isHeld: boolean) => `window.__touchGrassApp?.hold(${isHeld}); true;`;
const LEAVE_REELS = 'window.__touchGrassApp?.leaveReels(); true;';

function openInBrowser(url: string) {
  Linking.openURL(url).catch((error) => console.warn('Could not open link', error));
}

export function InstagramView() {
  const settings = useFilterSettings();
  const script = useMemo(() => buildFilterScript(settings), [settings]);
  const webView = useRef<WebView<object>>(null);
  const loadedScript = useRef(script);
  // Until the page says otherwise, assume a login, so that one is never cut off.
  const loggingIn = useRef(true);
  // The same, for what is drawn. A login is never covered or counted.
  const [isLogin, setIsLogin] = useState(true);
  const [inReels, setInReels] = useState(false);
  const over = useOver();
  // Whether "Instagram did not load" is showing. The old page can still be behind it.
  const [failed, setFailed] = useState(false);
  const reached = isLogin ? null : coverFor(over, inReels);
  // The old page stays silent after an error, but nothing may cover "Try again".
  const isHeld = reached !== null;
  const cover = failed ? null : reached;
  const isCovered = cover !== null;
  const canGoBack = useRef(false);
  // Changing this replaces the web view with a new one.
  const [webViewKey, setWebViewKey] = useState(0);
  // The web view is still loading until it has every picture, so go by when the page is ready.
  const [ready, setReady] = useState(false);
  const [isPlain, setIsPlain] = useState(false);
  // The page that last started to load. Empty from a reload until its page starts.
  const startedUrl = useRef('');
  const headerHeight = useHeaderHeight();
  const { colors, dark } = useTheme();
  const background = { backgroundColor: pageBackground(dark) };
  // Once dismissed, the notice stays away until the filters change or the app restarts.
  const [notice, setNotice] = useState<'none' | 'shown' | 'dismissed'>('none');

  // The page is covered again only after this, and not when it moves on by itself.
  const reload = useCallback(() => {
    setReady(false);
    setIsPlain(false);
    startedUrl.current = '';
    webView.current?.reload();
  }, []);

  const hold = useCallback(
    (on: boolean) => webView.current?.injectJavaScript(holdMedia(on)),
    [],
  );
  // Whether the page was told to stop and not yet to go on.
  const isHolding = useRef(false);
  // A new page does not know that it is covered.
  const holdAgain = () => {
    if (isHolding.current) hold(true);
  };

  const finish = () => {
    setReady(true);
    webView.current?.injectJavaScript(CHECK_BACKGROUND);
    holdAgain();
  };

  const startAgain = useCallback(() => {
    setReady(false);
    setIsPlain(false);
    setInReels(false);
    startedUrl.current = '';
    setWebViewKey((current) => current + 1);
  }, []);

  // The old web view can still report its history until the new one is there, so reset this then.
  useEffect(() => {
    canGoBack.current = false;
  }, [webViewKey]);

  // The page keeps running while the filters are open on top of it. Changed filters only take
  // effect on a page load, so reload once, and only if they changed.
  const applyFilters = useCallback(() => {
    if (loadedScript.current === script) return;
    loadedScript.current = script;
    setNotice('none');
    // iPhone keeps showing the old page until the new one is drawn.
    webView.current?.injectJavaScript(showPage(false));
    reload();
  }, [script, reload]);

  // Reload behind the filters once the user stops switching, or at once when they come back sooner.
  useFocusEffect(applyFilters);
  useEffect(() => {
    const timer = setTimeout(applyFilters, APPLY_DELAY);
    return () => clearTimeout(timer);
  }, [applyFilters]);

  useEffect(() => {
    if (!isHeld) return;
    isHolding.current = true;
    hold(true);
  }, [isHeld, hold]);
  // A higher limit must not start a video behind the settings, so wait until the user is back.
  useFocusEffect(
    useCallback(() => {
      if (isHeld || !isHolding.current) return;
      isHolding.current = false;
      hold(false);
    }, [isHeld, hold]),
  );

  // Counts only while the page can be used, and not under the settings.
  const isCounting = ready && !failed && !isLogin && !isCovered;
  useFocusEffect(
    useCallback(() => {
      if (!isCounting) return startClock([]);
      return startClock(inReels ? ['instagram', 'reels'] : ['instagram']);
    }, [isCounting, inReels]),
  );

  // The page behind the cover is still there, so it has to go somewhere else first.
  const leaveReels = useCallback(() => webView.current?.injectJavaScript(LEAVE_REELS), []);

  // Android's back button goes back in the page first, and only then leaves the app. When time has run
  // out, it leaves the Reels or the app.
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        if (cover === 'instagram') return false;
        if (cover === 'reels') {
          leaveReels();
          return true;
        }
        if (!canGoBack.current) return false;
        webView.current?.goBack();
        return true;
      });
      return () => subscription.remove();
    }, [cover, leaveReels]),
  );

  return (
    <SafeAreaView edges={['bottom']} style={styles.fill}>
      {/* iPhone's web view makes room for the keyboard itself. */}
      <KeyboardAvoidingView
        behavior="padding"
        enabled={Platform.OS === 'android'}
        keyboardVerticalOffset={headerHeight}
        style={styles.fill}>
        {notice === 'shown' && (
          <View
            accessibilityRole="alert"
            style={[styles.notice, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.noticeText, { color: colors.text }]}>Filters may not be working</Text>
            <TextButton title="Dismiss" onPress={() => setNotice('dismissed')} />
          </View>
        )}
        <View style={[styles.fill, background]}>
          {/* Always here, as adding it later would replace the web view. While the page is covered,
              nothing can reach it, also not a screen reader. */}
          <View
            collapsable={false}
            pointerEvents={isCovered ? 'none' : 'auto'}
            accessibilityElementsHidden={isCovered}
            importantForAccessibility={isCovered ? 'no-hide-descendants' : 'auto'}
            style={styles.fill}>
            <WebView<object>
              key={webViewKey}
              ref={webView}
              source={{ uri: INSTAGRAM_URL }}
              // Otherwise it is white until the page is drawn, which can be after it has loaded. Not for a
              // page without its own background, as that can have black text.
              style={!isPlain && background}
              injectedJavaScriptBeforeContentLoaded={script}
              // Every URL goes through onShouldStartLoadWithRequest, which makes the decision.
              originWhitelist={['*']}
              onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
                // Android does not send isTopFrame, and only asks about top-level web pages.
                if (isTopFrame === false) return true;
                const destination = whereToOpen(url, loggingIn.current);
                if (destination === 'browser') openInBrowser(url);
                return destination === 'in-app';
              }}
              onOpenWindow={({ nativeEvent: { targetUrl } }) => {
                const destination = whereToOpen(targetUrl, loggingIn.current);
                if (destination === 'browser') openInBrowser(targetUrl);
                if (destination === 'in-app') {
                  webView.current?.injectJavaScript(
                    `location.assign(${JSON.stringify(targetUrl)}); true;`,
                  );
                }
              }}
              onMessage={({ nativeEvent: { data } }) => {
                if (data === LOGIN_STARTED || data === LOGIN_ENDED) {
                  loggingIn.current = data === LOGIN_STARTED;
                  setIsLogin(data === LOGIN_STARTED);
                  holdAgain();
                }
                if (data === REELS_STARTED || data === REELS_ENDED) {
                  setInReels(data === REELS_STARTED);
                  holdAgain();
                }
                if (data === PAGE_READY) {
                  setReady(true);
                  setFailed(false);
                  holdAgain();
                }
                if (data === PLAIN_PAGE || data === COLORED_PAGE) setIsPlain(data === PLAIN_PAGE);
                if (!data.startsWith(PROBLEM_PREFIX)) return;
                console.warn('Filters may not be working', data);
                setNotice((current) => (current === 'none' ? 'shown' : current));
              }}
              // Android does not ask about forms that a page sends, so another website can still open.
              // Only a page that is really opening gets here. A refused link can reach
              // onNavigationStateChange on Android. The login state may be out of date, so assume a login.
              onLoadStart={({ nativeEvent: { url } }) => {
                startedUrl.current = url;
                if (whereToOpen(url, true) === 'browser') startAgain();
              }}
              // Facebook's login pages do not say when they are ready. An error has a code, and its
              // "Try again" must not be covered. Android also reports the end of pages that only sent
              // the user on, and of a load that a reload cancelled.
              onLoadEnd={({ nativeEvent }) => {
                const { current } = startedUrl;
                const isLast = current && (Platform.OS !== 'android' || nativeEvent.url === current);
                if ('code' in nativeEvent) {
                  setReady(true);
                  setFailed(true);
                  // The old page can still be there.
                  webView.current?.injectJavaScript(showPage(true));
                } else if (isLast) {
                  setFailed(false);
                  finish();
                }
              }}
              // Android does not always report the end of the page that started.
              onLoadProgress={({ nativeEvent: { progress } }) => {
                if (Platform.OS === 'android' && progress === 1 && startedUrl.current) finish();
              }}
              onNavigationStateChange={(state) => {
                canGoBack.current = state.canGoBack;
              }}
              onContentProcessDidTerminate={reload}
              // Android cannot use a web view again after its page process has stopped.
              onRenderProcessGone={startAgain}
              allowsBackForwardNavigationGestures
              allowsInlineMediaPlayback
              pullToRefreshEnabled
              startInLoadingState
              // The view below covers the page instead. Without this, the web view shows its own spinner.
              renderLoading={() => <></>}
              renderError={() => (
                <View style={[styles.error, { backgroundColor: colors.background }]}>
                  <Text style={[styles.errorTitle, { color: colors.text }]}>Instagram did not load</Text>
                  <Text style={[styles.errorText, { color: colors.text }]}>
                    Check your internet connection and try again.
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={reload}
                    style={styles.button}>
                    <Text style={styles.buttonText}>Try again</Text>
                  </Pressable>
                </View>
              )}
            />
          </View>
          {!ready && (
            <Animated.View exiting={FADE_OUT} style={[styles.loading, background]}>
              <ActivityIndicator />
            </Animated.View>
          )}
          {cover && <LimitCover limit={cover} onLeaveReels={leaveReels} />}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  noticeText: { flex: 1, fontSize: 15 },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  error: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 24,
  },
  errorTitle: { fontSize: 20, fontWeight: '600' },
  errorText: { fontSize: 15, opacity: 0.6, textAlign: 'center' },
  button: {
    marginTop: 16,
    backgroundColor: BRAND_GREEN,
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderRadius: 12,
  },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
});
