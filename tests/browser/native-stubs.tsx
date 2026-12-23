import { useEffect, type ReactNode } from 'react';
// @ts-expect-error The project has no types for this.
import { createRoot } from 'react-dom/client';

/** Stand-ins for everything native that `InstagramView` uses, so that it can run in a browser. */
const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
export {
  Box as ActivityIndicator,
  Box as KeyboardAvoidingView,
  Box as Pressable,
  Box as SafeAreaView,
  Box as Text,
  Box as TouchableOpacity,
  Box as View,
};
export const Linking = { openURL: async () => {} };
export const Platform = { OS: 'android' };
export const StyleSheet = { create: (styles: object) => styles };
export const DefaultTheme = { colors: {} };
export const DarkTheme = DefaultTheme;
export const useTheme = () => DefaultTheme;
export const useHeaderHeight = () => 0;
export const useFocusEffect = useEffect;
// The saved filters.
export default { getItemSync: () => null, setItemSync() {} };

/** What the test sees: the web view's props, how many there have been, and Android's back button. */
export const app = { webView: {} as Record<string, (event: object) => void>, webViews: 0, back: () => false };

export const BackHandler = {
  addEventListener(_name: string, listener: () => boolean) {
    app.back = listener;
    return { remove() {} };
  },
};

export function WebView(props: typeof app.webView) {
  useEffect(() => {
    app.webView = props;
  });
  useEffect(() => {
    app.webViews++;
  }, []);
  return null;
}

export function show(view: ReactNode) {
  createRoot(document.body.appendChild(document.createElement('div'))).render(view);
}
