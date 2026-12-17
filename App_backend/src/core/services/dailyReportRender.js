// The daily report as one person gets it: which parts they see, the graphs (SVG, drawn here), the page Chrome turns into
// the PDF, and the e-mail. Layout: a front page (what needs you, then one sentence per module), then one block per module.
// Everything that comes from a module or the database is escaped here. No script, nothing fetched from anywhere.
const { escapeHtml: esc, buildFrontendUrl } = require('../utils/emailLinks');
const { formatDate } = require('../utils/dates');

const BLUE = '#257de0';
const ORANGE = '#f47230';
const GRID = '#e3e3e3';
const LIGHTS = {
    problem: { color: '#dc3c3d', sign: '✕', word: 'Problem', ink: '#fff' },
    watch: { color: '#fbb315', sign: '!', word: 'Watch', ink: '#191919' },
    ok: { color: '#0aac23', sign: '✓', word: 'OK', ink: '#fff' }
};
const AREA_LABELS = {
    computing: 'Computing', prediction: 'Structure prediction', data: 'Data and microscopes', people: 'Lab and people',
    other: 'Other', mff: 'MFF itself'
};
const AREA_ORDER = ['computing', 'prediction', 'data', 'people', 'other', 'mff'];
const RANK = { problem: 0, watch: 1, ok: 2 };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const byLabel = (a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true });

// data: { day, until, test, parts: [{ id, label, area, state: 'answered' | 'nothing' | 'failed', part }] }
// sees(partId) -> may this person see it
function buildView(data, sees) {
    const parts = (data.parts || []).filter((p) => sees(p.id));
    const modules = parts.filter((p) => p.state !== 'nothing').map((p) => (p.state === 'failed'
        ? { id: p.id, label: p.label, area: p.area, light: 'watch', sentence: 'Did not answer.', needs: [], figures: [], graph: null, links: [], failed: true }
        : { id: p.id, label: p.label, area: p.area, failed: false, ...p.part }));
    const needs = [];
    for (const m of [...modules].sort((a, b) => RANK[a.light] - RANK[b.light] || byLabel(a, b))) {
        for (const n of m.needs) needs.push({ module: m.label, light: m.light, text: n.text, link: n.link });
        // a problem is always up front, also when its module named nothing to do
        if (m.light === 'problem' && !m.needs.length) needs.push({ module: m.label, light: m.light, text: m.sentence, link: m.links[0] || null });
    }
    const areas = AREA_ORDER
        .map((key) => ({ key, label: AREA_LABELS[key], modules: modules.filter((m) => (AREA_LABELS[m.area] ? m.area : 'other') === key).sort(byLabel) }))
        .filter((a) => a.modules.length);
    const [y, mo, d] = data.day.split('-').map(Number);
    return {
        day: data.day,
        date: formatDate(data.day),
        when: `${WEEKDAYS[new Date(y, mo - 1, d).getDay()]} ${formatDate(data.day)}, 00:00 to ${data.until || '24:00'}`,
        test: !!data.test,
        needs,
        areas,
        quiet: parts.filter((p) => p.state === 'nothing').map((p) => p.label).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
        problems: modules.filter((m) => m.light === 'problem').length,
        watch: modules.filter((m) => m.light === 'watch').length
    };
}

function subject(view) {
    const counts = [];
    if (view.problems) counts.push(`${view.problems} ${view.problems === 1 ? 'problem' : 'problems'}`);
    if (view.watch) counts.push(`${view.watch} to watch`);
    return `MFF daily report ${view.date}: ${counts.join(', ') || 'all well'}${view.test ? ' (test)' : ''}`;
}

// ── graphs ──────────────────────────────────────────────────────────────────
const W = 330;
const H = 130;
const n1 = (x) => Math.round(x * 10) / 10;
const text = (x, y, value, { anchor = 'middle', bold = false, size = 9.5 } = {}) => `<text x="${n1(x)}" y="${n1(y)}" text-anchor="${anchor}" font-family="Noto Sans, DejaVu Sans, Arial, sans-serif" font-size="${size}"${bold ? ' font-weight="600" fill="#191919"' : ' fill="#5f5f5f"'}>${esc(value)}</text>`;
const gridLine = (x1, x2, y) => `<line x1="${x1}" x2="${x2}" y1="${n1(y)}" y2="${n1(y)}" stroke="${GRID}"/>`;
const svg = (inner, height = H) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}">${inner}</svg>`;
const amountText = (v) => (v >= 10000 ? `${n1(v / 1000)}k` : String(n1(v)));
// a round number at or above the largest value
function roof(value) {
    if (value <= 0) return 1;
    const step = 10 ** Math.floor(Math.log10(value));
    return [1, 2, 2.5, 5, 10].map((m) => m * step).find((m) => m >= value);
}
// every label when there is room, else every second, third ... counting back from the last
const shown = (index, count, room) => (count - 1 - index) % Math.max(1, Math.ceil(count / room)) === 0;
const COLORS = [BLUE, '#8a63d2', '#12a594'];
const barColor = (series, i) => (series.bad ? ORANGE : COLORS[i % COLORS.length]);

function barsSvg({ labels, series }) {
    const totals = labels.map((_, k) => series.reduce((sum, s) => sum + s.values[k], 0));
    const top = roof(Math.max(...totals, 0));
    const [x0, y0, ph] = [34, H - 20, H - 34];
    const step = (W - x0 - 6) / labels.length;
    const bw = Math.min(24, step * 0.65);
    let out = [0, top / 2, top].map((v) => gridLine(x0, W, y0 - (ph * v) / top) + text(x0 - 5, y0 - (ph * v) / top + 3, amountText(v), { anchor: 'end' })).join('');
    labels.forEach((name, k) => {
        const x = x0 + step * k + (step - bw) / 2;
        let at = y0;
        series.forEach((s, i) => {
            const height = s.values[k] > 0 ? Math.max((ph * s.values[k]) / top, 1.5) : 0;
            at -= height;
            if (height) out += `<rect x="${n1(x)}" y="${n1(at)}" width="${n1(bw)}" height="${n1(height)}" fill="${barColor(s, i)}"/>`;
        });
        if (shown(k, labels.length, 8)) out += text(x + bw / 2, H - 6, name);
        // what went wrong on the last day, said above its bar
        const wrong = k === labels.length - 1 ? series.filter((s) => s.bad && s.values[k] > 0) : [];
        if (wrong.length) {
            const centre = x + bw / 2;
            const said = wrong.map((s) => `${amountText(s.values[k])} ${s.name}`).join(', ');
            const near = centre + said.length * 2.8 > W;
            out += text(near ? W : centre, at - 5, said, { anchor: near ? 'end' : 'middle', bold: true });
        }
    });
    return svg(out);
}

function lineSvg({ labels, values, goal }) {
    const top = roof(Math.max(...values, goal || 0));
    const [x0, y0, ph, right] = [34, H - 20, H - 34, 48];
    const X = (i) => x0 + ((W - x0 - right) * i) / (values.length - 1);
    const Y = (v) => y0 - (ph * v) / top;
    let out = [0, top / 2, top].map((v) => gridLine(x0, W - right, Y(v)) + text(x0 - 5, Y(v) + 3, amountText(v), { anchor: 'end' })).join('');
    if (goal) out += `<line x1="${x0}" x2="${W - right}" y1="${n1(Y(goal))}" y2="${n1(Y(goal))}" stroke="${ORANGE}" stroke-dasharray="4 3"/>${text(W - right + 4, Y(goal) + 3, amountText(goal), { anchor: 'start' })}`;
    out += `<polyline fill="none" stroke="${BLUE}" stroke-width="2" points="${values.map((v, i) => `${n1(X(i))},${n1(Y(v))}`).join(' ')}"/>`;
    const last = values.length - 1;
    out += `<circle cx="${n1(X(last))}" cy="${n1(Y(values[last]))}" r="4" fill="${BLUE}" stroke="#fff" stroke-width="2"/>`;
    // the last value beside its point, moved down when it would sit on the goal's number
    const clash = goal && Math.abs(Y(values[last]) - Y(goal)) < 12;
    out += text(X(last) + 7, Y(values[last]) + (clash ? 14 : 3), values[last].toLocaleString('en-GB'), { anchor: 'start', bold: true });
    labels.forEach((name, i) => { if (shown(i, labels.length, 5)) out += text(Math.max(X(i), x0 + 12), H - 6, name); });
    return svg(out);
}

function metersSvg({ rows }) {
    const out = rows.map((r, i) => {
        const y = 6 + i * 21;
        const color = r.light && r.light !== 'ok' ? LIGHTS[r.light].color : BLUE;
        return text(0, y + 9, r.name.length > 16 ? `${r.name.slice(0, 15)}…` : r.name, { anchor: 'start', size: 11.5 })
            + `<rect x="104" y="${y}" width="182" height="9" rx="4.5" fill="#eef1f5"/>`
            + (r.percent ? `<rect x="104" y="${y}" width="${n1((182 * r.percent) / 100)}" height="9" rx="4.5" fill="${color}"/>` : '')
            + text(W, y + 9, `${r.percent}%`, { anchor: 'end', bold: true, size: 11.5 });
    }).join('');
    return svg(out, 8 + rows.length * 21);
}

function nightsSvg({ labels, lights }) {
    const step = W / labels.length;
    const out = labels.map((name, i) => {
        const x = step * i + step / 2;
        const l = LIGHTS[lights[i]];
        return `<circle cx="${n1(x)}" cy="14" r="9" fill="${l.color}"/>`
            + `<text x="${n1(x)}" y="17.5" text-anchor="middle" font-family="DejaVu Sans, Arial" font-size="10" font-weight="700" fill="${l.ink}">${l.sign}</text>`
            + (shown(i, labels.length, 8) ? text(x, 38, name) : '');
    }).join('');
    return svg(out, 44);
}

const GRAPHS = { bars: barsSvg, line: lineSvg, meters: metersSvg, nights: nightsSvg };
const graphSvg = (graph) => (graph && GRAPHS[graph.type] ? GRAPHS[graph.type](graph) : '');
// the colour key of a bar graph with more than one series
const graphKey = (graph) => (graph && graph.type === 'bars' && graph.series.length > 1
    ? graph.series.map((s, i) => ({ name: s.name, color: barColor(s, i) })) : []);

// ── the page Chrome prints ──────────────────────────────────────────────────
const dot = (light) => `<i class="dot" style="background:${LIGHTS[light].color};color:${LIGHTS[light].ink}">${LIGHTS[light].sign}</i>`;
const link = (l, label, style = '') => {
    const url = l ? buildFrontendUrl(l.path) : '';
    return url ? `<a href="${esc(url)}"${style ? ` style="${style}"` : ''}>${esc(label || l.label)} ›</a>` : '';
};
const MAIL_LINK = 'color:#1b64be;font-weight:bold;text-decoration:none';
const quietLine = (view) => (view.quiet.length ? `<p class="quiet">Nothing to report: ${esc(view.quiet.join(', '))}.</p>` : '');

const CSS = `@page{size:A4;margin:13mm 14mm}*{box-sizing:border-box}body{margin:0;font:12px/1.45 "Noto Sans","DejaVu Sans",Arial,sans-serif;color:#191919;-webkit-print-color-adjust:exact;print-color-adjust:exact}
h1{font-size:23px;margin:0;line-height:1.2}.rt{border-bottom:2px solid #191919;padding-bottom:7px;margin-bottom:14px}.rt p{margin:2px 0 0;color:#5f5f5f}
h2{font-size:15px;margin:0}h3{font-size:12.5px;margin:15px 0 3px;color:#1b64be;break-after:avoid}h4{font-size:12px;margin:12px 0 5px;break-after:avoid}
a{color:#1b64be;text-decoration:none;white-space:nowrap;font-weight:600}
.dot{display:inline-flex;width:16px;height:16px;border-radius:50%;align-items:center;justify-content:center;font:700 10px/1 "DejaVu Sans",Arial;font-style:normal;flex:none}
.need{display:flex;gap:10px;align-items:center;border:1px solid #f0c4c4;background:#fdf4f4;border-radius:6px;padding:7px 11px;margin-bottom:5px;break-inside:avoid}.need p{margin:0;flex:1}
table{width:100%;border-collapse:collapse}tr{break-inside:avoid}td{padding:5px 8px 5px 0;border-bottom:1px solid #e9e9e9;vertical-align:top}td:first-child{width:24px}td:nth-child(2){width:112px}td:nth-child(4){text-align:right;width:56px}
.quiet{color:#5f5f5f;margin:12px 0}
.blocks.apart{break-before:page}.keep{break-inside:avoid}.row{display:flex;gap:6mm;margin-bottom:6mm;break-inside:avoid;align-items:stretch}
.blk{width:88mm;border:1px solid #dcdcdc;border-radius:7px;padding:11px 13px;display:flex;flex-direction:column}.blk header{display:flex;justify-content:space-between;align-items:center;gap:8px}
.chip{display:inline-flex;align-items:center;gap:5px;font-weight:600}.blk p{margin:5px 0 0}.blk svg{width:100%;height:auto}
.figs{display:flex;flex-wrap:wrap;gap:12px;margin-top:6px}.figs b{display:block;font-size:17px;line-height:1.2}.figs span{color:#5f5f5f;font-size:10.5px}
.key{font-size:10.5px;color:#5f5f5f;display:flex;flex-wrap:wrap;gap:10px}.key b{width:9px;height:9px;border-radius:2px;display:inline-block;margin-right:4px}
.links{display:flex;flex-wrap:wrap;gap:16px;margin-top:auto;padding-top:9px}
h3.first{margin-top:0}`;

function block(m) {
    const key = graphKey(m.graph);
    return `<section class="blk"><header><h2>${esc(m.label)}</h2><span class="chip">${dot(m.light)}${LIGHTS[m.light].word}</span></header><p>${esc(m.sentence)}</p>`
        + (m.figures.length ? `<div class="figs">${m.figures.map((f) => `<div><b>${esc(f.value)}</b><span>${esc(f.label)}</span></div>`).join('')}</div>` : '')
        + (m.graph ? `<h4>${esc(m.graph.title)}</h4>${graphSvg(m.graph)}` : '')
        + (key.length ? `<div class="key">${key.map((k) => `<span><b style="background:${k.color}"></b>${esc(k.name)}</span>`).join('')}</div>` : '')
        + `<div class="links">${m.links.map((l) => link(l)).join(' ')}</div></section>`;
}

function printHtml(view) {
    const need = view.needs.map((n) => `<div class="need">${dot(n.light)}<p><b>${esc(n.module)}</b> ${esc(n.text)}</p>${link(n.link)}</div>`).join('');
    const lines = view.areas.map((a) => `<h3>${a.label}</h3><table>${a.modules.map((m) => `<tr><td>${dot(m.light)}</td><td><b>${esc(m.label)}</b></td><td>${esc(m.sentence)}</td><td>${link(m.links[0], 'Open')}</td></tr>`).join('')}</table>`).join('');
    const blocks = view.areas.map((a) => {
        // a module that did not answer has only its line on the front page
        const cards = a.modules.filter((m) => !m.failed).map(block);
        if (!cards.length) return '';
        const rows = [];
        for (let i = 0; i < cards.length; i += 2) rows.push(`<div class="row">${cards[i]}${cards[i + 1] || ''}</div>`);
        // the heading stays with its first row when a page ends
        return `<div class="keep"><h3>${a.label}</h3>${rows[0]}</div>${rows.slice(1).join('')}`;
    }).join('');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(subject(view))}</title><style>${CSS}</style></head><body>`
        + `<div class="rt"><h1>MFF daily report${view.test ? ' (test)' : ''}</h1><p>${esc(view.when)}</p></div>`
        + (view.needs.length ? `<h4>Needs you</h4>${need}` : '<h4>Nothing needs you.</h4>')
        + lines + quietLine(view)
        + (blocks ? `<div class="blocks${view.areas.flatMap((a) => a.modules).filter((m) => !m.failed).length > 2 ? ' apart' : ''}">${blocks}</div>` : '')
        + '</body></html>';
}

// ── the e-mail (no SVG: mail programs drop it) ──────────────────────────────
// Round coloured signs, the things that need somebody in their own boxes, then one line per module.
const mailDot = (light) => `<span title="${LIGHTS[light].word}" style="display:inline-block;width:18px;height:18px;line-height:18px;border-radius:9px;background:${LIGHTS[light].color};color:${LIGHTS[light].ink};font-size:11px;font-weight:bold;text-align:center">${LIGHTS[light].sign}</span>`;
const cell = 'padding:6px 10px 6px 0;border-bottom:1px solid #e9e9e9;vertical-align:top';
const table = (rows) => `<table role="presentation" style="border-collapse:collapse;width:100%">${rows}</table>`;
const needBox = (n) => `<table role="presentation" style="border-collapse:separate;width:100%;border:1px solid #f0c4c4;background:#fdf4f4;border-radius:6px;margin-bottom:6px"><tr>`
    + `<td style="padding:8px 0 8px 10px;width:28px;vertical-align:middle">${mailDot(n.light)}</td>`
    + `<td style="padding:8px 10px;vertical-align:middle"><b>${esc(n.module)}</b> ${esc(n.text)}</td>`
    + `<td style="padding:8px 10px 8px 0;text-align:right;vertical-align:middle">${link(n.link, '', MAIL_LINK)}</td></tr></table>`;

// note: a sentence about the attachment (why there is none); reportPath: path of this report in MFF
function emailHtml(view, { note = '', reportPath = '' } = {}) {
    const open = reportPath ? buildFrontendUrl(reportPath) : '';
    const modules = view.areas.flatMap((a) => a.modules);
    return `<div style="font-family:Arial,sans-serif;font-size:13px;color:#191919;max-width:720px">`
        + (view.test ? `<p style="margin:0 0 10px;color:#5f5f5f">Test: ${esc(view.when)}</p>` : '')
        + (note ? `<p style="background:#fff4d6;padding:8px 10px;border-radius:6px">${esc(note)}</p>` : '')
        + (view.needs.length ? `<p style="margin:0 0 8px"><b>Needs you</b></p>${view.needs.map(needBox).join('')}` : '<p><b>Nothing needs you.</b></p>')
        + (modules.length ? `<p style="margin:16px 0 4px"><b>Every module in one line</b></p>${table(modules.map((m) => `<tr><td style="${cell};width:24px">${mailDot(m.light)}</td><td style="${cell};white-space:nowrap"><b>${esc(m.label)}</b></td><td style="${cell}">${esc(m.sentence)}</td></tr>`).join(''))}` : '')
        + (view.quiet.length ? `<p style="color:#5f5f5f">${view.quiet.length} ${view.quiet.length === 1 ? 'module' : 'modules'} had nothing to report.</p>` : '')
        + (open ? `<p><a href="${esc(open)}" style="${MAIL_LINK}">Open this report in MFF ›</a></p>` : '')
        + '</div>';
}

function emailText(view, { note = '', reportPath = '' } = {}) {
    const open = reportPath ? buildFrontendUrl(reportPath) : '';
    const row = (name, sentence, light) => `[${LIGHTS[light].word}] ${name}: ${sentence}`;
    return [
        `MFF daily report${view.test ? ' (test)' : ''}`, view.when, note,
        '', view.needs.length ? 'Needs you:' : 'Nothing needs you.',
        ...view.needs.map((n) => `${row(n.module, n.text, n.light)}${n.link && buildFrontendUrl(n.link.path) ? ` ${buildFrontendUrl(n.link.path)}` : ''}`),
        '', ...view.areas.flatMap((a) => a.modules).map((m) => row(m.label, m.sentence, m.light)),
        view.quiet.length ? `Nothing to report: ${view.quiet.join(', ')}.` : '',
        open ? `\nOpen this report in MFF: ${open}` : ''
    ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
}

module.exports = { buildView, subject, graphSvg, graphKey, printHtml, emailHtml, emailText, AREA_LABELS };
