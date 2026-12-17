// The few inline styles core's plain list-and-form pages share (theme variables only).
export const cell = { padding: '8px', borderBottom: '1px solid var(--line)', textAlign: 'left', verticalAlign: 'top' };
export const field = { width: '100%', boxSizing: 'border-box', padding: '8px', border: '1px solid var(--line)', borderRadius: '4px', background: 'var(--surface)', color: 'var(--ink)', fontSize: '14px' };
export const button = { padding: '6px 12px', border: '1px solid var(--line)', borderRadius: '4px', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer', fontSize: '13px' };
export const primary = { ...button, background: 'var(--brand)', borderColor: 'var(--brand)', color: 'var(--on-chrome)' };
export const danger = { ...button, color: 'var(--danger)', borderColor: 'var(--danger)' };
export const labelStyle = { display: 'block', fontWeight: 'bold', marginBottom: '4px', fontSize: '14px' };
export const errorBox = { padding: '10px', border: '1px solid var(--danger)', borderRadius: '4px', color: 'var(--danger)', marginBottom: '12px' };
export const noticeBox = { padding: '10px', border: '1px solid var(--status-ok)', borderRadius: '4px', color: 'var(--status-ok)', marginBottom: '12px' };

export const serverMessage = (err, fallback) => err?.response?.data?.error || err?.response?.data?.message || fallback;
