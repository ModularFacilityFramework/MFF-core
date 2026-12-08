import React, { useState, useEffect } from 'react';
import { formatDateTime } from './dates';
import { userOptionLabel, sortUsersByName } from './userOptions';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { HelpIcon, HelpTip } from './userHelp/HelpIcon';

function Tickets({ userData }) {
    // Remembered per user (pageState.js): the list tab, the new-ticket form being open and what is typed in it.
    const [activeTab, setActiveTab] = usePageState('core.tickets.tab', 'open', ['open', 'resolved']);
    const [showNewTicketForm, setShowNewTicketForm] = usePageState('core.tickets.showNew', false);
    const [notification, setNotification] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [newTicket, setNewTicket, resetNewTicket] = usePageState('core.tickets.newDraft', {
        title: '',
        category: 'technical',
        priority: 'medium',
        description: ''
    });

    const [tickets, setTickets] = useState([]);
    const [notificationUsers, setNotificationUsers] = useState([]);

    useEffect(() => {
        fetchTickets();
        fetchNotificationUsers();
    }, []);

    const fetchTickets = async () => {
        setLoading(true);
        try {
            const res = await api.get('/tickets');
            setTickets(res.data || []);
            setError('');
        } catch (err) {
            console.error('Error fetching tickets:', err);
            setError('Failed to load tickets. Please try again.');
            setTickets([]);
        } finally {
            setLoading(false);
        }
    };

    const fetchNotificationUsers = async () => {
        try {
            const res = await api.get('/tickets/notification-users');
            setNotificationUsers(res.data || []);
        } catch (err) {
            console.error('Error fetching notification users:', err);
            setNotificationUsers([]);
        }
    };

    const getFilteredTickets = () => {
        switch (activeTab) {
            case 'open':
                return tickets.filter(t => t.status === 'open');
            case 'resolved':
                return tickets.filter(t => t.status === 'resolved');
            default:
                return tickets;
        }
    };

    const getPriorityColor = (priority) => {
        switch (priority) {
            case 'high': return 'var(--danger)';
            case 'medium': return '#ffc107';
            case 'low': return '#28a745';
            default: return 'var(--ink-muted)';
        }
    };

    const getStatusColor = (status) => {
        switch (status) {
            case 'open': return 'var(--brand)';
            case 'resolved': return '#28a745';
            default: return 'var(--ink-muted)';
        }
    };

    const handleSubmitTicket = async (e) => {
        e.preventDefault();
        if (!newTicket.title || !newTicket.description) {
            setError('Please fill in all required fields');
            return;
        }

        try {
            await api.post('/tickets', newTicket);
            resetNewTicket();
            setShowNewTicketForm(false);
            setNotification('✅ Ticket created successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error creating ticket:', err);
            setError('Failed to create ticket. Please try again.');
        }
    };

    const handleStatusUpdate = async (ticketId, newStatus) => {
        try {
            await api.put(`/tickets/${ticketId}`, { status: newStatus });
            setNotification('✅ Ticket status updated successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error updating ticket status:', err);
            setError('Failed to update ticket status. Please try again.');
        }
    };

    const handleAddResponse = async (ticketId, responseMessage) => {
        try {
            await api.post(`/tickets/${ticketId}/response`, { response: responseMessage });
            setNotification('✅ Response added successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error adding response:', err);
            setError('Failed to add response. Please try again.');
        }
    };

    const handleDeleteTicket = async (ticketId, ticketTitle) => {
        try {
            await api.delete(`/tickets/${ticketId}`);
            setNotification('✅ Ticket deleted successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error deleting ticket:', err);
            setError('Failed to delete ticket. Please try again.');
        }
    };

    const handleAssignTicket = async (ticketId, userId) => {
        try {
            await api.put(`/tickets/${ticketId}/assign`, { assigned_to_id: userId });
            setNotification('✅ Ticket assigned successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error assigning ticket:', err);
            setError('Failed to assign ticket. Please try again.');
        }
    };

    const hasRole = (requiredRoles) => {
        if (!userData || !userData.roles) {
            return false;
        }

        const exactMatch = userData.roles.some(r => r.role && (requiredRoles.includes(r.role) || r.role === 'developer'));
        return exactMatch;
    };

    const canDeleteTickets = hasRole(['developer', 'administrator', 'facility_manager']);

    const getCategoryIcon = (category) => {
        switch (category) {
            case 'technical': return '🔧';
            case 'software': return '💻';
            case 'access': return '🔑';
            case 'documentation': return '📋';
            default: return '❓';
        }
    };

    if (loading) {
        return <div style={{ textAlign: 'center', padding: '20px' }}>Loading tickets...</div>;
    }

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <h2 style={{ margin: 0, color: 'var(--ink)' }}>Support Tickets<HelpIcon module="core" page="tickets" /></h2>
                <button
                    onClick={() => setShowNewTicketForm(true)}
                    style={{
                        padding: '10px 20px',
                        backgroundColor: 'var(--brand)',
                        color: 'white',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        fontSize: '14px'
                    }}
                >
                    + New Ticket
                </button>
            </div>

            {error && (
                <div style={{
                    backgroundColor: '#f8d7da',
                    border: '1px solid #f5c6cb',
                    color: '#721c24',
                    padding: '12px 20px',
                    borderRadius: '6px',
                    marginBottom: '20px',
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: '14px'
                }}>
                    {error}
                </div>
            )}

            {notification && (
                <div style={{
                    backgroundColor: notification.includes('⚠️') ? '#fff3cd' : '#d4edda',
                    border: `1px solid ${notification.includes('⚠️') ? '#ffeaa7' : '#c3e6cb'}`,
                    color: notification.includes('⚠️') ? '#856404' : '#155724',
                    padding: '12px 20px',
                    borderRadius: '6px',
                    marginBottom: '20px',
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: '14px'
                }}>
                    {notification}
                </div>
            )}

            {/* Ticket Status Tabs */}
            <div style={{ display: 'flex', marginBottom: '20px', borderBottom: '1px solid var(--line)' }}>
                {[
                    { key: 'open', label: 'Open', count: tickets.filter(t => t.status === 'open').length },
                    { key: 'resolved', label: 'Resolved', count: tickets.filter(t => t.status === 'resolved').length }
                ].map(tab => (
                    <button
                        key={tab.key}
                        onClick={() => setActiveTab(tab.key)}
                        style={{
                            padding: '10px 20px',
                            border: 'none',
                            backgroundColor: activeTab === tab.key ? 'var(--surface-alt)' : 'transparent',
                            borderBottom: activeTab === tab.key ? '2px solid var(--brand)' : 'none',
                            cursor: 'pointer',
                            fontSize: '14px',
                            fontWeight: activeTab === tab.key ? 'bold' : 'normal'
                        }}
                    >
                        {tab.label} ({tab.count})
                    </button>
                ))}
            </div>

            {/* New Ticket Modal */}
            {showNewTicketForm && (
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: 'rgba(0,0,0,0.5)',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    zIndex: 1000
                }}>
                    <div style={{
                        backgroundColor: 'var(--surface)',
                        padding: '30px',
                        borderRadius: '8px',
                        width: '90%',
                        maxWidth: '500px',
                        maxHeight: '80vh',
                        overflowY: 'auto'
                    }}>
                        <h3 style={{ marginTop: 0, marginBottom: '20px' }}>Create New Ticket</h3>
                        <form onSubmit={handleSubmitTicket}>
                            <div style={{ marginBottom: '15px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Title *
                                </label>
                                <input
                                    type="text"
                                    value={newTicket.title}
                                    onChange={(e) => setNewTicket({...newTicket, title: e.target.value})}
                                    style={{
                                        width: '100%',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px',
                                        fontSize: '14px'
                                    }}
                                    placeholder="Brief description of the issue"
                                />
                            </div>

                            <div style={{ display: 'flex', gap: '15px', marginBottom: '15px' }}>
                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                        Category
                                    </label>
                                    <select
                                        value={newTicket.category}
                                        onChange={(e) => setNewTicket({...newTicket, category: e.target.value})}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px',
                                            fontSize: '14px'
                                        }}
                                    >
                                        <option value="technical">Technical Issue</option>
                                        <option value="software">Software/System</option>
                                        <option value="access">Access/Security</option>
                                        <option value="documentation">Documentation</option>
                                    </select>
                                </div>

                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                        <HelpTip module="core" tab="tickets" tipKey="priority">Priority</HelpTip>
                                    </label>
                                    <select
                                        value={newTicket.priority}
                                        onChange={(e) => setNewTicket({...newTicket, priority: e.target.value})}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px',
                                            fontSize: '14px'
                                        }}
                                    >
                                        <option value="low">Low</option>
                                        <option value="medium">Medium</option>
                                        <option value="high">High</option>
                                    </select>
                                </div>
                            </div>

                            <div style={{ marginBottom: '20px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Description *
                                </label>
                                <textarea
                                    value={newTicket.description}
                                    onChange={(e) => setNewTicket({...newTicket, description: e.target.value})}
                                    style={{
                                        width: '100%',
                                        height: '100px',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px',
                                        fontSize: '14px',
                                        resize: 'vertical'
                                    }}
                                    placeholder="Detailed description of the issue..."
                                />
                            </div>

                            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                                <button
                                    type="button"
                                    onClick={() => { setShowNewTicketForm(false); resetNewTicket(); }}
                                    style={{
                                        padding: '10px 20px',
                                        backgroundColor: 'var(--ink-muted)',
                                        color: 'white',
                                        border: 'none',
                                        borderRadius: '4px',
                                        cursor: 'pointer'
                                    }}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    style={{
                                        padding: '10px 20px',
                                        backgroundColor: 'var(--brand)',
                                        color: 'white',
                                        border: 'none',
                                        borderRadius: '4px',
                                        cursor: 'pointer'
                                    }}
                                >
                                    Create Ticket
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Tickets List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                {getFilteredTickets().length === 0 ? (
                    <div style={{ 
                        textAlign: 'center', 
                        padding: '40px',
                        backgroundColor: 'var(--surface-alt)',
                        borderRadius: '8px',
                        color: 'var(--ink-muted)'
                    }}>
                        No {activeTab.replace('_', ' ')} tickets found.
                    </div>
                ) : (
                    getFilteredTickets().map(ticket => (
                        <div key={ticket.id} style={{
                            backgroundColor: 'var(--surface)',
                            border: '1px solid var(--line)',
                            borderRadius: '8px',
                            padding: '20px',
                            boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
                        }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
                                <div style={{ flex: 1 }}>
                                    <h3 style={{ margin: '0 0 5px 0', color: 'var(--ink)' }}>
                                        {getCategoryIcon(ticket.category)} {ticket.title}
                                    </h3>
                                    <div style={{ fontSize: '14px', color: 'var(--ink-muted)', marginBottom: '10px' }}>
                                        <span>Ticket #{ticket.id}</span>
                                        <span style={{ margin: '0 10px' }}>•</span>
                                        <span>Created: {formatDateTime(ticket.created_at)}</span>
                                        <span style={{ margin: '0 10px' }}>•</span>
                                        <span>By: {ticket.user_name}</span>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                                    <span style={{
                                        padding: '4px 8px',
                                        backgroundColor: getPriorityColor(ticket.priority),
                                        color: 'white',
                                        borderRadius: '12px',
                                        fontSize: '12px',
                                        fontWeight: 'bold'
                                    }}>
                                        {ticket.priority.toUpperCase()}
                                    </span>
                                    <span style={{
                                        padding: '4px 8px',
                                        backgroundColor: getStatusColor(ticket.status),
                                        color: 'white',
                                        borderRadius: '12px',
                                        fontSize: '12px',
                                        fontWeight: 'bold'
                                    }}>
                                        {ticket.status.replace('_', ' ').toUpperCase()}
                                    </span>
                                </div>
                            </div>
                            
                            <p style={{ margin: '0 0 15px 0', color: 'var(--ink-muted)', lineHeight: '1.5' }}>
                                {ticket.description}
                            </p>
                            
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '14px', color: 'var(--ink-muted)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <span>Assigned to: <strong>{ticket.assigned_to}</strong></span>
                                    {canDeleteTickets && (
                                        <select
                                            onChange={(e) => {
                                                if (e.target.value) {
                                                    handleAssignTicket(ticket.id, e.target.value);
                                                    e.target.value = '';
                                                }
                                            }}
                                            style={{
                                                padding: '4px 8px',
                                                backgroundColor: '#17a2b8',
                                                color: 'white',
                                                border: 'none',
                                                borderRadius: '4px',
                                                cursor: 'pointer',
                                                fontSize: '12px'
                                            }}
                                        >
                                            <option value="">Assign to...</option>
                                            {sortUsersByName(notificationUsers).map(user => (
                                                <option key={user.id} value={user.id}>
                                                    {userOptionLabel(user)}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                </div>
                                <div style={{ display: 'flex', gap: '10px' }}>
                                    <button 
                                        onClick={() => {
                                            // In a real app, this would open a detailed view modal
                                            alert(`Ticket Details:\n\nID: #${ticket.id}\nTitle: ${ticket.title}\nCategory: ${ticket.category}\nPriority: ${ticket.priority}\nStatus: ${ticket.status}\nUser: ${ticket.user_name} (${ticket.user_email})\nCreated: ${formatDateTime(ticket.created_at)}\nDescription: ${ticket.description}`);
                                        }}
                                        style={{
                                            padding: '5px 10px',
                                            backgroundColor: '#17a2b8',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '4px',
                                            cursor: 'pointer',
                                            fontSize: '12px'
                                        }}
                                    >
                                        View Details
                                    </button>
                                    {ticket.status !== 'resolved' && (
                                        <>
                                            <select
                                                onChange={(e) => {
                                                    if (e.target.value && e.target.value !== ticket.status) {
                                                        handleStatusUpdate(ticket.id, e.target.value);
                                                        e.target.value = ticket.status; // Reset select
                                                    }
                                                }}
                                                style={{
                                                    padding: '5px 8px',
                                                    backgroundColor: '#28a745',
                                                    color: 'white',
                                                    border: 'none',
                                                    borderRadius: '4px',
                                                    cursor: 'pointer',
                                                    fontSize: '12px'
                                                }}
                                            >
                                                <option value="">Update Status</option>
                                                {ticket.status !== 'open' && <option value="open">Mark as Open</option>}
                                                {ticket.status !== 'resolved' && <option value="resolved">Mark as Resolved</option>}
                                            </select>
                                            <button 
                                                onClick={() => {
                                                    const response = prompt('Enter your response to this ticket:');
                                                    if (response && response.trim()) {
                                                        handleAddResponse(ticket.id, response.trim());
                                                    }
                                                }}
                                                style={{
                                                    padding: '5px 10px',
                                                    backgroundColor: '#ffc107',
                                                    color: 'black',
                                                    border: 'none',
                                                    borderRadius: '4px',
                                                    cursor: 'pointer',
                                                    fontSize: '12px'
                                                }}
                                            >
                                                Add Response
                                            </button>
                                        </>
                                    )}
                                    <button
                                        onClick={() => {
                                            const emailSubject = `Re: Ticket #${ticket.id} - ${ticket.title}`;
                                            const emailBody = `Dear ${ticket.user_name},\n\nRegarding your ticket #${ticket.id}:\n\n${ticket.description}\n\nBest regards,\nFacility Management Team`;
                                            window.location.href = `mailto:${ticket.user_email}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;
                                        }}
                                        style={{
                                            padding: '5px 10px',
                                            backgroundColor: '#6f42c1',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '4px',
                                            cursor: 'pointer',
                                            fontSize: '12px'
                                        }}
                                    >
                                        📧 Email User
                                    </button>
                                    {canDeleteTickets && (
                                        <button
                                            onClick={() => handleDeleteTicket(ticket.id, ticket.title)}
                                            style={{
                                                padding: '5px 10px',
                                                backgroundColor: 'var(--danger)',
                                                color: 'white',
                                                border: 'none',
                                                borderRadius: '4px',
                                                cursor: 'pointer',
                                                fontSize: '12px'
                                            }}
                                        >
                                            Delete
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}

export default Tickets;