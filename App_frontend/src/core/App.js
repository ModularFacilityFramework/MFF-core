import React, { Suspense, lazy, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute.js';
import { AuthProvider, useAuth } from './context/AuthContext';
import ErrorBoundary from './components/ErrorBoundary';
import { getConfig } from './config/appConfig';
import { getModules } from './config/modules';
import { getMenuPages } from './moduleSlots';
import styles from './styles/AppLayout.module.css';

// Code-split major route components
const LoginPage = lazy(() => import('./LoginPage.js'));
const Dashboard = lazy(() => import('./Dashboard.js'));
const ResetPasswordPage = lazy(() => import('./ResetPasswordPage.js'));
const RegisterPage = lazy(() => import('./RegisterPage.js'));
const SearchPage = lazy(() => import('./SearchPage.js'));
const ReportsPage = lazy(() => import('./ReportsPage.js'));
const CollaborationPage = lazy(() => import('./CollaborationPage.js'));

function App() {
    // Browser tab title otherwise stays permanently as CRA's public/index.html
    // default ("React App") — nothing else in the app ever sets document.title.
    useEffect(() => {
        getConfig().then(config => {
            if (config.bannerTitle) document.title = config.bannerTitle;
        });
    }, []);

    // Modules that register a standalone page (registerMenuPage) need their own
    // <Route>, gated the same way Dashboard.js gates its module tabs — only when
    // the backend reports the module as active.
    const [activeModules, setActiveModules] = useState([]);
    useEffect(() => {
        getModules().then(setActiveModules);
    }, []);
    const menuPageRoutes = getMenuPages().filter(page =>
        activeModules.some(m => m.id === page.moduleId)
    );

    return (
        <AuthProvider>
            <BrowserRouter
                basename={process.env.REACT_APP_BASENAME}
                future={{
                    v7_startTransition: true,
                    v7_relativeSplatPath: true,
                }}
            >
                <a href="#main" className={styles.skipLink}>Skip to main content</a>
                <ErrorBoundary>
                    <Suspense fallback={<div role="status" aria-live="polite" style={{ marginTop: '100px', textAlign: 'center' }}>Loading...</div>}>
                        <main id="main" role="main" tabIndex={-1}>
                            <Routes>
                                {/* Public routes */}
                                <Route path="/login" element={<LoginPage />} />
                                <Route path="/register" element={<RegisterWrapper />} />
                                <Route path="/reset" element={<ResetWrapper />} />

                                {/* Protected routes */}
                                <Route element={<ProtectedRoute />}>
                                    <Route path="/dashboard" element={<DashboardWrapper />} />
                                    <Route path="/search" element={<SearchPage />} />
                                    <Route path="/reports" element={<ReportsPage />} />
                                    <Route path="/collaboration" element={<CollaborationPage />} />
                                    {menuPageRoutes.map(page => (
                                        <Route key={page.key} path={page.path} element={<page.component />} />
                                    ))}
                                </Route>

                                {/* Default redirect */}
                                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                                {/* Fallback */}
                                <Route path="*" element={<Navigate to="/dashboard" replace />} />
                            </Routes>
                        </main>
                    </Suspense>
                </ErrorBoundary>
            </BrowserRouter>
        </AuthProvider>
    );
}

// Wrapper to pass userData and logout to Dashboard using AuthContext
function DashboardWrapper() {
    const { userData, logout, isAuthenticated } = useAuth();
    const navigate = require('react-router-dom').useNavigate();

    const handleLogout = async () => {
        await logout();
        navigate('/login', { replace: true });
    };

    // Guard against null userData while context initializes
    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }
    if (!userData) {
        return (
            <div style={{ marginTop: '100px', textAlign: 'center' }}>Initializing session...</div>
        );
    }

    return <Dashboard userData={userData} onLogout={handleLogout} />;
}

export default App;

// Wrapper to render RegisterPage and handle cancel navigation
function RegisterWrapper() {
    const navigate = require('react-router-dom').useNavigate();
    const handleCancel = () => {
        navigate('/login', { replace: true });
    };
    return <RegisterPage onCancel={handleCancel} />;
}

// Wrapper to adapt query param token for ResetPasswordPage and navigate on complete
function ResetWrapper() {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const navigate = require('react-router-dom').useNavigate();
    const handleComplete = () => {
        navigate('/login', { replace: true });
    };
    return <ResetPasswordPage token={token} onComplete={handleComplete} />;
}
