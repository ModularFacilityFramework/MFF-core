// The old address of a part of a parent module: goes to where it is shown now, keeping the query, hash and state.
import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';

export default function PartRedirect({ to }) {
    const location = useLocation();
    const [pathname, query] = to.split('?');
    const search = new URLSearchParams(location.search);
    new URLSearchParams(query).forEach((value, name) => search.set(name, value));
    return <Navigate to={{ pathname, search: `?${search.toString()}`, hash: location.hash }} state={location.state} replace />;
}
