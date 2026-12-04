import React, { useState } from 'react';
import { formatDateTime } from './dates';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';

function Feedback({ userData }) {
    // Remembered per user (pageState.js): the tab and the feedback being written (a draft, cleared on submit)
    const [activeTab, setActiveTab] = usePageState('core.feedback.tab', 'submit', ['submit', 'view']);
    const [showThankYou, setShowThankYou] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback, resetFeedback] = usePageState('core.feedback.draft', {
        type: 'suggestion',
        category: 'general',
        title: '',
        description: '',
        rating: 5,
        anonymous: false
    });
    const [feedbackList, setFeedbackList] = useState([]);

    const handleSubmitFeedback = (e) => {
        e.preventDefault();
        if (!feedback.title || !feedback.description) {
            setError('Please fill in all required fields');
            return;
        }

        const newFeedback = {
            ...feedback,
            id: Date.now(),
            created_at: new Date().toISOString(),
            username: feedback.anonymous ? 'Anonymous' : (userData?.username || 'User'),
            status: 'submitted',
            response: null
        };

        setFeedbackList([newFeedback, ...feedbackList]);
        resetFeedback();
        setShowThankYou(true);
        setError('');

        setTimeout(() => {
            setShowThankYou(false);
            setActiveTab('view');
        }, 2000);
    };

    const getTypeColor = (type) => {
        switch (type) {
            case 'suggestion': return 'var(--brand)';
            case 'complaint': return 'var(--danger)';
            case 'compliment': return '#28a745';
            default: return 'var(--ink-muted)';
        }
    };

    const getStatusColor = (status) => {
        switch (status) {
            case 'submitted': return '#17a2b8';
            case 'under_review': return '#ffc107';
            case 'planned': return '#fd7e14';
            case 'resolved': return '#28a745';
            case 'acknowledged': return '#6f42c1';
            default: return 'var(--ink-muted)';
        }
    };

    const getTypeIcon = (type) => {
        switch (type) {
            case 'suggestion': return '💡';
            case 'complaint': return '⚠️';
            case 'compliment': return '👍';
            default: return '💬';
        }
    };

    const renderStars = (rating, interactive = false) => {
        return (
            <div style={{ display: 'flex', gap: '2px' }}>
                {[1, 2, 3, 4, 5].map(star => (
                    <span
                        key={star}
                        onClick={interactive ? () => setFeedback({...feedback, rating: star}) : undefined}
                        style={{
                            color: star <= rating ? '#ffc107' : 'var(--line)',
                            fontSize: '20px',
                            cursor: interactive ? 'pointer' : 'default'
                        }}
                    >
                        ★
                    </span>
                ))}
            </div>
        );
    };

    return (
        <div style={{ padding: '20px' }}>
            <h2 style={{ marginBottom: '20px', color: 'var(--ink)' }}>User Feedback<HelpIcon module="core" page="feedback" /></h2>

            {error && (
                <div style={{
                    padding: '10px',
                    backgroundColor: '#f8d7da',
                    border: '1px solid #f5c6cb',
                    borderRadius: '4px',
                    color: '#721c24',
                    marginBottom: '20px'
                }}>
                    {error}
                </div>
            )}

            {/* Tab Navigation */}
            <div style={{ display: 'flex', marginBottom: '20px', borderBottom: '1px solid var(--line)' }}>
                <button
                    onClick={() => setActiveTab('submit')}
                    style={{
                        padding: '10px 20px',
                        border: 'none',
                        backgroundColor: activeTab === 'submit' ? 'var(--surface-alt)' : 'transparent',
                        borderBottom: activeTab === 'submit' ? '2px solid var(--brand)' : 'none',
                        cursor: 'pointer',
                        fontSize: '14px',
                        fontWeight: activeTab === 'submit' ? 'bold' : 'normal'
                    }}
                >
                    Submit Feedback
                </button>
                <button
                    onClick={() => setActiveTab('view')}
                    style={{
                        padding: '10px 20px',
                        border: 'none',
                        backgroundColor: activeTab === 'view' ? 'var(--surface-alt)' : 'transparent',
                        borderBottom: activeTab === 'view' ? '2px solid var(--brand)' : 'none',
                        cursor: 'pointer',
                        fontSize: '14px',
                        fontWeight: activeTab === 'view' ? 'bold' : 'normal'
                    }}
                >
                    View Feedback ({feedbackList.length})
                </button>
            </div>

            {/* Submit Feedback Tab */}
            {activeTab === 'submit' && (
                <div>
                    {showThankYou ? (
                        <div style={{
                            textAlign: 'center',
                            padding: '40px',
                            backgroundColor: '#d4edda',
                            border: '1px solid #c3e6cb',
                            borderRadius: '8px',
                            color: '#155724'
                        }}>
                            <h3>Thank you for your feedback!</h3>
                            <p>Your feedback has been submitted and will be reviewed by our team.</p>
                        </div>
                    ) : (
                        <form onSubmit={handleSubmitFeedback} style={{
                            backgroundColor: 'var(--surface)',
                            padding: '30px',
                            border: '1px solid var(--line)',
                            borderRadius: '8px'
                        }}>
                            <div style={{ display: 'flex', gap: '20px', marginBottom: '20px' }}>
                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                        Feedback Type
                                    </label>
                                    <select
                                        value={feedback.type}
                                        onChange={(e) => setFeedback({...feedback, type: e.target.value})}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px',
                                            fontSize: '14px'
                                        }}
                                    >
                                        <option value="suggestion">Suggestion</option>
                                        <option value="complaint">Complaint</option>
                                        <option value="compliment">Compliment</option>
                                    </select>
                                </div>

                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                        Category
                                    </label>
                                    <select
                                        value={feedback.category}
                                        onChange={(e) => setFeedback({...feedback, category: e.target.value})}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px',
                                            fontSize: '14px'
                                        }}
                                    >
                                        <option value="general">General</option>
                                        <option value="equipment">Equipment</option>
                                        <option value="booking">Booking System</option>
                                        <option value="staff">Staff</option>
                                        <option value="training">Training</option>
                                        <option value="facilities">Facilities</option>
                                    </select>
                                </div>
                            </div>

                            <div style={{ marginBottom: '20px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Title *
                                </label>
                                <input
                                    type="text"
                                    value={feedback.title}
                                    onChange={(e) => setFeedback({...feedback, title: e.target.value})}
                                    style={{
                                        width: '100%',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px',
                                        fontSize: '14px'
                                    }}
                                    placeholder="Brief summary of your feedback"
                                />
                            </div>

                            <div style={{ marginBottom: '20px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Description *
                                </label>
                                <textarea
                                    value={feedback.description}
                                    onChange={(e) => setFeedback({...feedback, description: e.target.value})}
                                    style={{
                                        width: '100%',
                                        height: '120px',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px',
                                        fontSize: '14px',
                                        resize: 'vertical'
                                    }}
                                    placeholder="Please provide detailed feedback..."
                                />
                            </div>

                            <div style={{ marginBottom: '20px' }}>
                                <label style={{ display: 'block', marginBottom: '10px', fontWeight: 'bold' }}>
                                    Overall Rating
                                </label>
                                {renderStars(feedback.rating, true)}
                                <small style={{ color: 'var(--ink-muted)', display: 'block', marginTop: '5px' }}>
                                    Click on stars to rate (1 = Poor, 5 = Excellent)
                                </small>
                            </div>

                            <div style={{ marginBottom: '20px' }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <input
                                        type="checkbox"
                                        checked={feedback.anonymous}
                                        onChange={(e) => setFeedback({...feedback, anonymous: e.target.checked})}
                                        style={{ margin: 0 }}
                                    />
                                    <span style={{ fontSize: '14px' }}>Submit anonymously</span>
                                </label>
                            </div>

                            <button
                                type="submit"
                                style={{
                                    padding: '12px 30px',
                                    backgroundColor: 'var(--brand)',
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer',
                                    fontSize: '16px',
                                    fontWeight: 'bold'
                                }}
                            >
                                Submit Feedback
                            </button>
                        </form>
                    )}
                </div>
            )}

            {/* View Feedback Tab */}
            {activeTab === 'view' && (
                <div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                        {feedbackList.length === 0 ? (
                            <div style={{ 
                                textAlign: 'center', 
                                padding: '40px',
                                backgroundColor: 'var(--surface-alt)',
                                borderRadius: '8px',
                                color: 'var(--ink-muted)'
                            }}>
                                No feedback submitted yet.
                            </div>
                        ) : (
                            feedbackList.map(item => (
                                <div key={item.id} style={{
                                    backgroundColor: 'var(--surface)',
                                    border: '1px solid var(--line)',
                                    borderRadius: '8px',
                                    padding: '20px',
                                    boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
                                }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
                                        <div style={{ flex: 1 }}>
                                            <h3 style={{ margin: '0 0 5px 0', color: 'var(--ink)' }}>
                                                {getTypeIcon(item.type)} {item.title}
                                            </h3>
                                            <div style={{ fontSize: '14px', color: 'var(--ink-muted)', marginBottom: '10px' }}>
                                                <span>#{item.id}</span>
                                                <span style={{ margin: '0 10px' }}>•</span>
                                                <span>{formatDateTime(item.created_at)}</span>
                                                <span style={{ margin: '0 10px' }}>•</span>
                                                <span>By: {item.username}</span>
                                                <span style={{ margin: '0 10px' }}>•</span>
                                                <span>Category: {item.category}</span>
                                            </div>
                                        </div>
                                        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                                            <span style={{
                                                padding: '4px 8px',
                                                backgroundColor: getTypeColor(item.type),
                                                color: 'white',
                                                borderRadius: '12px',
                                                fontSize: '12px',
                                                fontWeight: 'bold'
                                            }}>
                                                {item.type.toUpperCase()}
                                            </span>
                                            <span style={{
                                                padding: '4px 8px',
                                                backgroundColor: getStatusColor(item.status),
                                                color: 'white',
                                                borderRadius: '12px',
                                                fontSize: '12px',
                                                fontWeight: 'bold'
                                            }}>
                                                {item.status.replace('_', ' ').toUpperCase()}
                                            </span>
                                        </div>
                                    </div>
                                    
                                    <p style={{ margin: '0 0 15px 0', color: 'var(--ink-muted)', lineHeight: '1.5' }}>
                                        {item.description}
                                    </p>

                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
                                        <div>
                                            <span style={{ fontSize: '14px', color: 'var(--ink-muted)', marginRight: '10px' }}>Rating:</span>
                                            {renderStars(item.rating)}
                                        </div>
                                    </div>
                                    
                                    {item.response && (
                                        <div style={{
                                            backgroundColor: 'var(--surface-alt)',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px',
                                            padding: '15px',
                                            marginTop: '15px'
                                        }}>
                                            <h4 style={{ margin: '0 0 10px 0', color: 'var(--brand)', fontSize: '14px' }}>
                                                Team Response:
                                            </h4>
                                            <p style={{ margin: 0, color: 'var(--ink-muted)', fontSize: '14px', lineHeight: '1.5' }}>
                                                {item.response}
                                            </p>
                                        </div>
                                    )}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export default Feedback;