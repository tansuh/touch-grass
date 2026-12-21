import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef } from 'react';
import { ActivityIndicator, Linking, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { useFilterSettings } from '@/filters/settings';
import { buildFilterScript } from '@/instagram/filter-script';
import { INSTAGRAM_URL, whereToOpen } from '@/instagram/urls';

function openInBrowser(url: string) {
  Linking.openURL(url).catch((error) => console.warn('Could not open link', error));
}

export function InstagramView() {
  const settings = useFilterSettings();
  const script = useMemo(() => buildFilterScript(settings), [settings]);
  const webView = useRef<WebView<object>>(null);
  const loadedScript = useRef(script);

  // The page keeps running while the filters are open on top of it. Changed filters only take
  // effect on a page load, so reload once when the user comes back, and only if they changed.
  useFocusEffect(
    useCallback(() => {
      if (loadedScript.current === script) return;
      loadedScript.current = script;
      webView.current?.reload();
    }, [script]),
  );

  return (
    <SafeAreaView edges={['bottom']} style={styles.fill}>
      <WebView<object>
        ref={webView}
        source={{ uri: INSTAGRAM_URL }}
        injectedJavaScriptBeforeContentLoaded={script}
        // Every URL goes through onShouldStartLoadWithRequest, which makes the decision.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          if (!isTopFrame) return true;
          const destination = whereToOpen(url);
          if (destination === 'browser') openInBrowser(url);
          return destination === 'in-app';
        }}
        onOpenWindow={({ nativeEvent: { targetUrl } }) => {
          const destination = whereToOpen(targetUrl);
          if (destination === 'browser') openInBrowser(targetUrl);
          if (destination === 'in-app') {
            webView.current?.injectJavaScript(
              `location.assign(${JSON.stringify(targetUrl)}); true;`,
            );
          }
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
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
