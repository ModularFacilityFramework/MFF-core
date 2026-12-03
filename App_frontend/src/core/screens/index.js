// coreApi.screens and coreApi.ui.ScreenHost: generated screens of the programs run through Nucleo (see ScreenHost.js).
import ScreenHost from './ScreenHost';
import { registerWidget, registerAction } from './registry';
import { registerBuiltins } from './builtins';
import { FORMATS } from './formats';

registerBuiltins(registerWidget);

/**
 * coreApi.screens: registerWidget(moduleId, className, Component) for a promoted widget the module draws itself,
 * registerAction(moduleId, name, fn) for a client-only action a binding may name, and formats: the screen formats this
 * core draws. A module checks `coreApi.screens === true`-style with `!!coreApi.screens` (an older core has none).
 */
export const screens = Object.freeze({ registerWidget, registerAction, formats: FORMATS, contract: 1 });
export { ScreenHost };
