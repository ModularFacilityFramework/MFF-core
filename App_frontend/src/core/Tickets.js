import React, { useState, useEffect } from 'react';
import { formatDateTime } from './dates';
import UserPicker from './components/UserPicker';
import Dialog from './components/Dialog';
import SearchBox from './components/SearchBox';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { useSearchedRows } from './tables/useSearchedRows';
import { HelpIcon, HelpTip } from './userHelp/HelpIcon';

// Support tickets. "+ New Ticket" above the list, "Add Response" and "View Details" on each ticket open a dialog over the
// page (the user's rule 4a); Cancel, the x and Escape close it and drop what was typed, what is half-typed stays if the
// user leaves the page. The search box above the list is core's (rule 4b).
const SEARCH_FIELDS = ['id', 'title', 'description', 'category', 'priority', 'status', 'user_name', 'assigned_to', 'created_at'];

function Tickets({ userData }) {
    // Remembered per user (pageState.js): the list tab, the new-ticket form being open and what is typed in it, the ticket
    // being answered and the answer typed, the ticket whose details are open.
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

    const [respondingId, setRespondingId] = usePageState('core.tickets.responding', null, (v) => v === null || typeof v === 'number');
    const [responseText, setResponseText, resetResponseText] = usePageState('core.tickets.responseDraft', '', (v) => typeof v === 'string');
    const [viewingId, setViewingId] = usePageState('core.tickets.viewing', null, (v) => v === null || typeof v === 'number');
    const [formError, setFormError] = useState('');

    const [tickets, setTickets] = useState([]);
    const [notificationUsers, setNotificationUsers] = useState([]);

    useEffect(() => {
        fetchTickets();
        fetchNotificationUsers();
    }, []);

    const fetchTickets = async () => {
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

    const search = useSearchedRows(getFilteredTickets(), { rememberAs: 'core.tickets.list', fields: SEARCH_FIELDS });

    const getPriorityColor = (priority) => {
        switch (priority) {
            case 'high': return 'var(--danger)';
            case 'medium': return 'var(--status-warn)';
            case 'low': return 'var(--status-ok)';
            default: return 'var(--ink-muted)';
        }
    };

    const getStatusColor = (status) => {
        switch (status) {
            case 'open': return 'var(--brand)';
            case 'resolved': return 'var(--status-ok)';
            default: return 'var(--ink-muted)';
        }
    };

    const closeNewTicket = () => { setShowNewTicketForm(false); resetNewTicket(); setFormError(''); };

    const handleSubmitTicket = async (e) => {
        if (e) e.preventDefault();
        if (!newTicket.title || !newTicket.description) {
            setFormError('Please fill in all required fields');
            return;
        }

        try {
            await api.post('/tickets', newTicket);
            closeNewTicket();
            setNotification('✅ Ticket created successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error creating ticket:', err);
            setFormError('Failed to create ticket. Please try again.');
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

    const closeResponse = () => { setRespondingId(null); resetResponseText(); setFormError(''); };

    const handleAddResponse = async () => {
        if (!responseText.trim()) { setFormError('Please write your response'); return; }
        try {
            await api.post(`/tickets/${respondingId}/response`, { response: responseText.trim() });
            closeResponse();
            setNotification('✅ Response added successfully!');
            setTimeout(() => setNotification(''), 5000);
            fetchTickets();
        } catch (err) {
            console.error('Error adding response:', err);
            setFormError('Failed to add response. Please try again.');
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

    const responding = tickets.find((t) => t.id === respondingId) || null;
    const viewing = tickets.find((t) => t.id === viewingId) || null;
    const tabTickets = getFilteredTickets();

    if (loading) {
        return <div style={{ textAlign: 'center', padding: '20px' }}>Loading tickets...</div>;
    }

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <h2 style={{ margin: 0, color: 'var(--ink)' }}>Support Tickets<HelpIcon module="core" page="tickets" /></h2>
                <button type="button" className="mff-btn mff-btn-primary"
                    onClick={() => { setFormError(''); setShowNewTicketForm(true); }}
                >
                    + New Ticket
                </button>
            </div>

            {error && (
                <div style={{
                    backgroundColor: 'var(--danger-soft)',
                    border: '1px solid var(--danger)',
                    color: 'var(--danger)',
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
                    backgroundColor: notification.includes('⚠️') ? 'var(--warn-soft)' : 'var(--ok-soft)',
                    border: `1px solid ${notification.includes('⚠️') ? 'var(--status-warn)' : 'var(--status-ok)'}`,
                    color: notification.includes('⚠️') ? 'var(--status-warn)' : 'var(--status-ok)',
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

            {/* New Ticket */}
            {showNewTicketForm && (
                <Dialog title="Create New Ticket" onClose={closeNewTicket} width={520}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeNewTicket}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={handleSubmitTicket}>Create Ticket</button>
                        </>
                    )}>
                    <form onSubmit={handleSubmitTicket}>
                        <div className="mff-field">
                            <label className="mff-label" htmlFor="ticket-title">Title *</label>
                            <input id="ticket-title" className="mff-input mff-input-block" type="text" value={newTicket.title}
                                onChange={(e) => setNewTicket({ ...newTicket, title: e.target.value })} placeholder="Brief description of the issue" />
                        </div>

                        <div style={{ display: 'flex', gap: '15px' }}>
                            <div className="mff-field" style={{ flex: 1 }}>
                                <label className="mff-label" htmlFor="ticket-category">Category</label>
                                <select id="ticket-category" className="mff-input mff-input-block" value={newTicket.category}
                                    onChange={(e) => setNewTicket({ ...newTicket, category: e.target.value })}>
                                    <option value="technical">Technical Issue</option>
                                    <option value="software">Software/System</option>
                                    <option value="access">Access/Security</option>
                                    <option value="documentation">Documentation</option>
                                </select>
                            </div>

                            <div className="mff-field" style={{ flex: 1 }}>
                                <label className="mff-label" htmlFor="ticket-priority">
                                    <HelpTip module="core" tab="tickets" tipKey="priority">Priority</HelpTip>
                                </label>
                                <select id="ticket-priority" className="mff-input mff-input-block" value={newTicket.priority}
                                    onChange={(e) => setNewTicket({ ...newTicket, priority: e.target.value })}>
                                    <option value="low">Low</option>
                                    <option value="medium">Medium</option>
                                    <option value="high">High</option>
                                </select>
                            </div>
                        </div>

                        <div className="mff-field">
                            <label className="mff-label" htmlFor="ticket-description">Description *</label>
                            <textarea id="ticket-description" className="mff-input mff-input-block" rows={6} value={newTicket.description}
                                onChange={(e) => setNewTicket({ ...newTicket, description: e.target.value })} placeholder="Detailed description of the issue..." />
                        </div>
                        {formError && <div className="mff-error" role="alert">{formError}</div>}
                    </form>
                </Dialog>
            )}

            {/* Add a response to one ticket */}
            {responding && (
                <Dialog title={`Respond to ticket #${responding.id}`} onClose={closeResponse} width={520}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeResponse}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={handleAddResponse}>Add Response</button>
                        </>
                    )}>
                    <div className="mff-hint">{responding.title}</div>
                    <label className="mff-label" htmlFor="ticket-response">Your response</label>
                    <textarea id="ticket-response" className="mff-input mff-input-block" rows={6} value={responseText}
                        onChange={(e) => setResponseText(e.target.value)} placeholder="Enter your response to this ticket" />
                    {formError && <div className="mff-error" role="alert">{formError}</div>}
                </Dialog>
            )}

            {/* The details of one ticket */}
            {viewing && (
                <Dialog title={`Ticket #${viewing.id}`} onClose={() => setViewingId(null)} width={560}
                    actions={<button type="button" className="mff-btn" onClick={() => setViewingId(null)}>Close</button>}>
                    <h4 style={{ margin: '0 0 8px' }}>{getCategoryIcon(viewing.category)} {viewing.title}</h4>
                    <div>Category: <strong>{viewing.category}</strong></div>
                    <div>Priority: <strong>{viewing.priority}</strong></div>
                    <div>Status: <strong>{viewing.status}</strong></div>
                    <div>From: <strong>{viewing.user_name}</strong>{viewing.user_email ? ` (${viewing.user_email})` : ''}</div>
                    <div>Created: <strong>{formatDateTime(viewing.created_at)}</strong></div>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{viewing.description}</p>
                </Dialog>
            )}

            {/* Tickets List */}
            {tabTickets.length > 0 && <SearchBox search={search} placeholder="Search tickets" />}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                {tabTickets.length === 0 ? (
                    <div style={{ 
                        textAlign: 'center', 
                        padding: '40px',
                        backgroundColor: 'var(--surface-alt)',
                        borderRadius: '8px',
                        color: 'var(--ink-muted)'
                    }}>
                        No {activeTab.replace('_', ' ')} tickets found.
                    </div>
                ) : !search.rows.length ? (
                    <div className="mff-muted">No ticket matches.</div>
                ) : (
                    search.rows.map(ticket => (
                        <div key={ticket.id} style={{
                            backgroundColor: 'var(--surface)',
                            border: '1px solid var(--line)',
                            borderRadius: '8px',
                            padding: '20px',
                            boxShadow: '0 2px 4px var(--shadow)'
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
                                        color: 'var(--on-chrome)',
                                        borderRadius: '12px',
                                        fontSize: '12px',
                                        fontWeight: 'bold'
                                    }}>
                                        {ticket.priority.toUpperCase()}
                                    </span>
                                    <span style={{
                                        padding: '4px 8px',
                                        backgroundColor: getStatusColor(ticket.status),
                                        color: 'var(--on-chrome)',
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
                                        <div style={{ width: '220px' }}>
                                            <UserPicker value={null} choices={notificationUsers} placeholder="Assign to..."
                                                onChange={(id) => { if (id) handleAssignTicket(ticket.id, id); }} />
                                        </div>
                                    )}
                                </div>
                                <div style={{ display: 'flex', gap: '10px' }}>
                                    <button className="mff-btn mff-btn-primary mff-btn-small" 
                                        aria-label={`View details of ticket ${ticket.id}`}
                                        onClick={() => setViewingId(ticket.id)}
                                    >
                                        View Details
                                    </button>
                                    {ticket.status !== 'resolved' && (
                                        <>
                                            <select className="mff-input"
                                                onChange={(e) => {
                                                    if (e.target.value && e.target.value !== ticket.status) {
                                                        handleStatusUpdate(ticket.id, e.target.value);
                                                        e.target.value = ticket.status; // Reset select
                                                    }
                                                }}
                                               
                                            >
                                                <option value="">Update Status</option>
                                                {ticket.status !== 'open' && <option value="open">Mark as Open</option>}
                                                {ticket.status !== 'resolved' && <option value="resolved">Mark as Resolved</option>}
                                            </select>
                                            <button className="mff-btn mff-btn-accent mff-btn-small" 
                                                aria-label={`Add response to ticket ${ticket.id}`}
                                                onClick={() => { setFormError(''); setRespondingId(ticket.id); }}
                                            >
                                                Add Response
                                            </button>
                                        </>
                                    )}
                                    <button className="mff-btn mff-btn-primary mff-btn-small"
                                        onClick={() => {
                                            const emailSubject = `Re: Ticket #${ticket.id} - ${ticket.title}`;
                                            const emailBody = `Dear ${ticket.user_name},\n\nRegarding your ticket #${ticket.id}:\n\n${ticket.description}\n\nBest regards,\nFacility Management Team`;
                                            window.location.href = `mailto:${ticket.user_email}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;
                                        }}
                                       
                                    >
                                        📧 Email User
                                    </button>
                                    {canDeleteTickets && (
                                        <button className="mff-btn mff-btn-danger mff-btn-small"
                                            onClick={() => handleDeleteTicket(ticket.id, ticket.title)}
                                           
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