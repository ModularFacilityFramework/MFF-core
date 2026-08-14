import React, { Suspense, lazy } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

const ForceMfaSetup = lazy(() => import('../ForceMfaSetup.js'));

const ProtectedRoute = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated, userData, logout } = useAuth();

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  // Wait for the profile to load before deciding whether MFA setup must be forced —
  // otherwise a fresh page load would flash the MFA screen for an already-enrolled user.
  if (!userData) {
    return <div style={{ marginTop: '100px', textAlign: 'center' }}>Initializing session...</div>;
  }

  // MFA is mandatory: any authenticated user without it enabled is blocked from every
  // protected route (not just the dashboard) until they complete enrollment.
  if (!userData.user?.totp_enabled) {
    const handleLogout = async () => {
      await logout();
      navigate('/login', { replace: true });
    };
    return (
      <Suspense fallback={<div style={{ marginTop: '100px', textAlign: 'center' }}>Loading...</div>}>
        <ForceMfaSetup onLogout={handleLogout} />
      </Suspense>
    );
  }

  return <Outlet />;
};

export default ProtectedRoute;
