// The browser's calls to core's screens routes (App_backend/src/core/routes/screensRoutes.js). Never Nucleo itself.
import api, { getBaseURL, getEffectiveToken } from '../api/client';

const seg = encodeURIComponent;

function failure(err) {
  const data = err && err.response && err.response.data;
  return {
    ok: false,
    reason: (data && data.reason) || 'error',
    message: (data && (data.error || data.message)) || (err && err.message) || 'The request failed',
    status: err && err.response ? err.response.status : 0
  };
}

export const screensClient = {
  /** { ok, description, bindings, hash, formats, notice } or { ok: false, message, status }.
   *  "top" (here and below): the window that includes the screen, when it is not the window itself. */
  async getScreen(module, app, screen, top) {
    try {
      const res = await api.get(`/screens/${seg(module)}/${seg(app)}/screen/${seg(screen)}${top ? `?top=${seg(top)}` : ''}`);
      return res.data;
    } catch (err) { return failure(err); }
  },
  /** The program's answer { ok, message, errors, result, events }; a refusal by core is ok: false with a message. */
  async quick(module, app, { screen, top, name, args = {}, project }) {
    try {
      const res = await api.post(`/screens/${seg(module)}/${seg(app)}/quick`, { screen, name, args, ...(top ? { top } : {}), ...(project ? { project } : {}) });
      return res.data;
    } catch (err) { return failure(err); }
  },
  /** A picture or PDF of one of the screen's file roots, as a URL for <img>/<object> (the token goes in the query). */
  fileUrl(module, app, { screen, top, root, path, max }) {
    const token = getEffectiveToken();
    const query = new URLSearchParams({ screen, root, path, ...(top ? { top } : {}), ...(max ? { max: String(max) } : {}), ...(token ? { token } : {}) });
    return `${getBaseURL()}/screens/${seg(module)}/${seg(app)}/file?${query.toString()}`;
  },
  /** Server-Sent Events of one open screen. Returns close(). onMessage({type, events?}). */
  openEvents(module, app, screen, onMessage) {
    if (typeof EventSource === 'undefined') { onMessage({ type: 'unavailable' }); return () => {}; }
    const token = getEffectiveToken();
    const query = new URLSearchParams({ screen, ...(token ? { token } : {}) });
    const source = new EventSource(`${getBaseURL()}/screens/${seg(module)}/${seg(app)}/events?${query.toString()}`);
    ['events', 'reset', 'unavailable'].forEach((type) => {
      source.addEventListener(type, (event) => {
        let data = { type };
        try { data = JSON.parse(event.data); } catch (_) { /* the type alone is enough */ }
        onMessage(data);
        if (type === 'unavailable') source.close();
      });
    });
    return () => source.close();
  }
};

export default screensClient;
