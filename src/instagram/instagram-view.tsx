import { useFocusEffect, useTheme } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Button, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { useFilterSettings } from '@/filters/settings';
import { buildFilterScript } from '@/instagram/filter-script';
import { LOGIN_ENDED, LOGIN_STARTED, PROBLEM_PREFIX } from '@/instagram/messages';
import { INSTAGRAM_URL, whereToOpen } from '@/instagram/urls';
import { BRAND_GREEN } from '@/theme';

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
  const { colors } = useTheme();
  // Once dismissed, the notice stays away until the filters change or the app restarts.
  const [notice, setNotice] = useState<'none' | 'shown' | 'dismissed'>('none');

  // The page keeps running while the filters are open on top of it. Changed filters only take
  // effect on a page load, so reload once when the user comes back, and only if they changed.
  useFocusEffect(
    useCallback(() => {
      if (loadedScript.current === script) return;
      loadedScript.current = script;
      setNotice('none');
      webView.current?.reload();
    }, [script]),
  );

  return (
    <SafeAreaView edges={['bottom']} style={styles.fill}>
      {notice === 'shown' && (
        <View
          accessibilityRole="alert"
          style={[styles.notice, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.noticeText, { color: colors.text }]}>Filters may not be working</Text>
          <Button title="Dismiss" color={colors.primary} onPress={() => setNotice('dismissed')} />
        </View>
      )}
      <WebView<object>
        ref={webView}
        source={{ uri: INSTAGRAM_URL }}
        injectedJavaScriptBeforeContentLoaded={script}
        // Every URL goes through onShouldStartLoadWithRequest, which makes the decision.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          if (!isTopFrame) return true;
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
          }
          if (!data.startsWith(PROBLEM_PREFIX)) return;
          console.warn('Filters may not be working', data);
          setNotice((current) => (current === 'none' ? 'shown' : current));
        }}
        onContentProcessDidTerminate={() => webView.current?.reload()}
        allowsBackForwardNavigationGestures
        allowsInlineMediaPlayback
        pullToRefreshEnabled
        startInLoadingState
        renderLoading={() => (
          <View style={styles.loading}>
            <ActivityIndicator />
          </View>
        )}
        renderError={() => (
          <View style={[styles.error, { backgroundColor: colors.background }]}>
            <Text style={[styles.errorTitle, { color: colors.text }]}>Instagram did not load</Text>
            <Text style={[styles.errorText, { color: colors.text }]}>
              Check your internet connection and try again.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => webView.current?.reload()}
              style={styles.button}>
              <Text style={styles.buttonText}>Try again</Text>
            </Pressable>
          </View>
        )}
      />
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
