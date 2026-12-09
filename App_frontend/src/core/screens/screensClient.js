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
  async quick(module, app, { screen, top, name, args = {}, project, onMeta }) {
    try {
      const res = await api.post(`/screens/${seg(module)}/${seg(app)}/quick`, { screen, name, args, ...(top ? { top } : {}), ...(project ? { project } : {}) });
      if (onMeta) {
        // what the stats log wants to know of the answer: its size and core's Server-Timing
        const length = Number(res.headers && res.headers['content-length']);
        onMeta({ bytes: Number.isFinite(length) && length > 0 ? length : JSON.stringify(res.data || '').length, serverTiming: res.headers && res.headers['server-timing'] });
      }
      return res.data;
    } catch (err) { return failure(err); }
  },
  /** One batch of measured actions for the server's stats log. keepalive: the page is closing. Never throws. */
  async sendStats(entries, { keepalive = false } = {}) {
    try {
      if (keepalive && typeof fetch === 'function') {
        const token = getEffectiveToken();
        await fetch(`${getBaseURL()}/screens/stats`, {
          method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ entries })
        });
        return;
      }
      await api.post('/screens/stats', { entries });
    } catch (_) { /* a batch that cannot be sent is dropped */ }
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
