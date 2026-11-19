// The one backend shape for chart endpoints (consumed by the frontend DrillDownPie - see
// App_frontend/src/core/components/charts/chartData.js):
//   { success: true, data: [ { key, name, value, meta? } ] }
// A module builds that from any SQL result with toChartSlices(), reached as coreApi.toChartSlices:
//   res.json(coreApi.chartResponse(rows, { key: 'supplier_id', name: 'supplier_name', value: 'total' }));
// Numbers always arrive as numbers (the driver may hand back strings/BigInt for COUNT/SUM/DECIMAL), a missing
// name becomes `unknownName`, zero/negative/NaN values are dropped, and the biggest slice comes first.

/**
 * @param {Array<object>} rows SQL rows
 * @param {{ key?: string, name?: string, value?: string, unknownName?: string, sort?: boolean, meta?: string[] }} [map]
 *        column names to read; defaults to key/name/value
 * @returns {Array<{ key: string|number, name: string, value: number, meta?: object }>}
 */
function toChartSlices(rows, map = {}) {
    const keyCol = map.key || 'key';
    const nameCol = map.name || 'name';
    const valueCol = map.value || 'value';
    const unknownName = map.unknownName || 'Unknown';
    const slices = (Array.isArray(rows) ? rows : [])
        .map((row) => {
            const rawName = row[nameCol];
            const name = rawName === null || rawName === undefined || String(rawName).trim() === '' ? unknownName : String(rawName);
            const rawKey = row[keyCol];
            const slice = {
                key: rawKey === null || rawKey === undefined ? name : (typeof rawKey === 'bigint' ? Number(rawKey) : rawKey),
                name,
                value: Number(row[valueCol])
            };
            if (Array.isArray(map.meta) && map.meta.length) {
                slice.meta = {};
                for (const col of map.meta) slice.meta[col] = typeof row[col] === 'bigint' ? Number(row[col]) : row[col];
            }
            return slice;
        })
        .filter((s) => Number.isFinite(s.value) && s.value > 0);
    if (map.sort !== false) slices.sort((a, b) => b.value - a.value);
    return slices;
}

/** { success: true, data } - what the DrillDownPie loader expects from an endpoint. */
function chartResponse(rows, map) {
    return { success: true, data: toChartSlices(rows, map) };
}

module.exports = { toChartSlices, chartResponse };
