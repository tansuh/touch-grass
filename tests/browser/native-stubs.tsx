import { useEffect, useImperativeHandle, useSyncExternalStore, type ReactNode, type Ref } from 'react';
// @ts-expect-error The project has no types for this.
import { createRoot } from 'react-dom/client';

/** Stand-ins for everything native that `InstagramView` uses, so that it can run in a browser. */
const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
export {
  Box as KeyboardAvoidingView,
  Box as Pressable,
  Box as SafeAreaView,
  Box as Text,
  Box as TouchableOpacity,
  Box as View,
};
export const ActivityIndicator = () => <progress />;
// Without the animation, as if the phone asks for less motion.
export const FadeOut = { duration() {} };
export const Linking = { openURL: async () => {} };
// A test can change this before it opens the view.
export const Platform = { OS: 'android' };
export const StyleSheet = { create: (styles: object) => styles };
export const DefaultTheme = { colors: {} };
export const DarkTheme = DefaultTheme;
export const useTheme = () => DefaultTheme;
export const useHeaderHeight = () => 0;
// The saved filters, and `Animated`.
export default { getItemSync: () => null, setItemSync() {}, View: Box };

/**
 * What the test sees: the web view's props, how many there have been, how often they were told to
 * reload, the scripts that they were told to run, and Android's back button.
 */
export const app = {
  webView: {} as Record<string, (event: object) => void>,
  webViews: 0,
  reloads: 0,
  /** The scripts, and `reload` for each reload, in order. */
  scripts: [] as string[],
  back: () => false,
  /** Whether the screen is in front, and not under the filters. */
  setFocused(focused: boolean) {
    isFocused = focused;
    listeners.forEach((listener) => listener());
  },
};

let isFocused = true;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function useFocusEffect(effect: () => void | (() => void)) {
  const focused = useSyncExternalStore(subscribe, () => isFocused);
  useEffect(() => (focused ? effect() : undefined), [effect, focused]);
}

export const BackHandler = {
  addEventListener(_name: string, listener: () => boolean) {
    app.back = listener;
    return { remove() {} };
  },
};

export function WebView({ ref, ...props }: typeof app.webView & { ref?: Ref<object> }) {
  useImperativeHandle(
    ref,
    () => ({
      goBack() {},
      injectJavaScript: (script: string) => void app.scripts.push(script),
      reload() {
        app.reloads++;
        app.scripts.push('reload');
      },
    }),
    [],
  );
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
