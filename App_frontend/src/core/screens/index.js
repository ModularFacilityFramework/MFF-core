// coreApi.screens and coreApi.ui.ScreenHost: generated screens of the programs run through Nucleo (see ScreenHost.js).
import ScreenHost from './ScreenHost';
import { registerWidget } from './registry';
import { registerBuiltins } from './builtins';
import { FORMATS } from './formats';

registerBuiltins(registerWidget);

/**
 * coreApi.screens: registerWidget(moduleId, className, Component) for a promoted widget the module draws itself, and
 * formats: the screen formats this core draws. A screen module is UI only: it adds no actions of its own. A module
 * checks for the feature with `!!coreApi.screens` (an older core has none).
 */
export const screens = Object.freeze({ registerWidget, formats: FORMATS, contract: 1 });
export { ScreenHost };
