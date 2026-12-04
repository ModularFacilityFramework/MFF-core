// coreApi.ui.SupplierPicker: choose one of core's suppliers (Setup -> Suppliers).
//   <coreApi.ui.SupplierPicker value={supplierId} onChange={(id, supplier) => ...} label="Supplier" />
// value is a supplier id or null (the module keeps the id). Inactive suppliers are not offered, but the one already
// chosen stays, marked. An id whose supplier was deleted is said so. supplier is { id, name, short_name, is_active, tags }.
import React, { useEffect, useId, useState } from 'react';
import api from '../api/client';
import { field, labelStyle, serverMessage } from './plainStyles';

export default function SupplierPicker({ value = null, onChange, label = 'Supplier', allowInactive = false, disabled = false, required = false }) {
    const [suppliers, setSuppliers] = useState(null);
    const [error, setError] = useState('');
    const id = useId();

    useEffect(() => {
        let live = true;
        api.get('/suppliers/names')
            .then((res) => { if (live) setSuppliers(res.data || []); })
            .catch((err) => { if (live) setError(serverMessage(err, 'The suppliers could not be read')); });
        return () => { live = false; };
    }, []);

    const all = suppliers || [];
    const offered = all.filter((s) => allowInactive || s.is_active || s.id === value);
    const gone = suppliers && value != null && !all.some((s) => s.id === value);

    return (
        <div>
            {label && <label htmlFor={id} style={labelStyle}>{label}</label>}
            <select id={id} style={field} value={value ?? ''} disabled={disabled || !suppliers} required={required}
                onChange={(e) => {
                    const picked = e.target.value ? Number(e.target.value) : null;
                    onChange(picked, all.find((s) => s.id === picked) || null);
                }}>
                <option value="">{suppliers ? 'No supplier' : 'Loading…'}</option>
                {gone && <option value={value}>A deleted supplier</option>}
                {offered.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}{s.is_active ? '' : ' (inactive)'}</option>
                ))}
            </select>
            {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', marginTop: '4px' }}>{error}</div>}
        </div>
    );
}
