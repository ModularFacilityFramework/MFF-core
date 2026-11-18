import React, { Suspense, lazy, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getConfig } from '../config/appConfig';

const ForceMfaSetup = lazy(() => import('../ForceMfaSetup.js'));

const ProtectedRoute = () => {
  const location = useLocation();
  const navigate = useNavigate();
  // The MFA gate is about the person actually logged in, never about whoever a developer is previewing.
  const { isAuthenticated, realUserData: userData, logout } = useAuth();
  const [deploymentMode, setDeploymentMode] = useState(null);

  // Fetched (not read via getConfigSync's default-to-'standard' shortcut) because a
  // raw page refresh can reach this component before /api/config has ever resolved in
  // this tab — trusting a guessed default here would momentarily force or skip the MFA
  // gate incorrectly, not just cause a cosmetic flash.
  useEffect(() => {
    getConfig().then(config => setDeploymentMode(config.deploymentMode || 'standard'));
  }, []);

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  // Wait for the profile AND deployment mode to load before deciding whether MFA setup
  // must be forced — otherwise a fresh page load would flash the MFA screen for an
  // already-enrolled user, or briefly force it in predetermined mode.
  if (!userData || deploymentMode === null) {
    return <div style={{ marginTop: '100px', textAlign: 'center' }}>Initializing session...</div>;
  }

  // MFA is mandatory in standard mode: any authenticated user without it enabled is
  // blocked from every protected route (not just the dashboard) until they complete
  // enrollment. In predetermined mode this gate is skipped entirely - MFA is
  // deliberately not enforced for that deployment. See
  // docs/MFF-Core_predetermined-mode.md.
  if (deploymentMode !== 'predetermined' && !userData.user?.totp_enabled) {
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
