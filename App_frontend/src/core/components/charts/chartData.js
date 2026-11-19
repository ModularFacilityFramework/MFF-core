// The ONE data shape every chart in the app agrees on (backend: utils/chartData.js, coreApi.toChartSlices):
//   { success: true, data: [ { key, name, value } ] }
// key  - stable identifier of the slice (an id, or the name); what a drill-down/filter is keyed on
// name - what the person reads on the legend and tooltip
// value- a positive number (a count, an amount)
// Optional per slice: color, children (a nested dataset for drill-down), meta (anything the caller wants back).

/** Accepts the API response body, its `data` array, or a plain array, and returns clean slices. */
export function normalizeSlices(raw) {
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.data) ? raw.data : []);
    return list
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
            ...item,
            key: item.key !== undefined && item.key !== null ? item.key : item.name,
            name: item.name === undefined || item.name === null || item.name === '' ? 'Unknown' : String(item.name),
            value: Number(item.value)
        }))
        .filter((item) => Number.isFinite(item.value));
}

/**
 * GET a chart endpoint and return its slices. `api` is the app's axios client (coreApi.api / apiGet); for a
 * module, `fetchSlices(coreApi.api, '/mymodule/stats/by-supplier', { year: 2025 })`.
 */
export async function fetchSlices(api, url, params) {
    const res = await api.get(url, params ? { params } : undefined);
    return normalizeSlices(res.data);
}
