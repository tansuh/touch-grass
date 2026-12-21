import type { FilterSettings } from '../filters/settings';
import { PAGE_SCRIPT } from './page-script.generated.mjs';

/**
 * Builds the script that applies the filters inside instagram.com. It is a string because it runs
 * in the web page, not in React Native. Its code is in `page-script.ts`.
 */
export function buildFilterScript(settings: FilterSettings): string {
  return `(function () {
${PAGE_SCRIPT}
TouchGrass.run(${JSON.stringify(settings)});
})(); true;`;
}
