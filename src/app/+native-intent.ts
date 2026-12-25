/** Decides what a link such as touchgrass://filters opens. Only the filters have a link. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (/^[^:]+:\/{2,3}filters\/?(?:[?#]|$)/.test(path)) return '/settings/filters';
  // While the app is open, null stays on the current screen.
  return initial ? '/' : null;
}
