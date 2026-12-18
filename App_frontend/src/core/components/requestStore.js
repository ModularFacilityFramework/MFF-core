// The "Request a feature or change" button sits before every page's help "?" (HelpIcon), many on a screen at times; ONE box
// answers them all (RequestHost, in the app shell). A button only says "open it"; the host reads where the person is.
const listeners = new Set();

export const openRequest = () => listeners.forEach((fn) => fn());
export const onOpenRequest = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
