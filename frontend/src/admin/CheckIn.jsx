import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import api from '../api/client';
import { Alert } from '../components/ui';
import AttendeeAnswers from '../components/AttendeeAnswers';
import '../pages/checkoutAttendees.css';
import { formatDateTime, StatusBadge } from '../utils/format';

const failure = (err, fallback) => err.response?.data?.message || fallback;

export default function CheckIn() {
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState(null);
  const [verdict, setVerdict] = useState(null);
  const [result, setResult] = useState(null); // { type: 'success'|'error'|'warn', message }
  const [loading, setLoading] = useState(false);
  const [event, setEvent] = useState(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [events, setEvents] = useState({ items: [], pages: 1, loading: true, error: '' });

  useEffect(() => {
    let current = true;
    setEvents((value) => ({ ...value, loading: true, error: '' }));
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.get('/admin/scanner/events', { params: { search: search.trim(), page } });
        if (current) setEvents({ items: data.data.events, pages: Math.max(1, data.data.pages), loading: false, error: '' });
      } catch (err) {
        if (current) setEvents({ items: [], pages: 1, loading: false, error: failure(err, 'Could not load events.') });
      }
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [search, page]);

  function clearTicket() {
    setTicket(null);
    setVerdict(null);
    setResult(null);
  }

  function chooseEvent(id) {
    setEvent(events.items.find((item) => String(item.id) === id) || null);
    clearTicket();
  }

  async function lookup(e) {
    e.preventDefault();
    if (!code.trim() || !event) return;
    setLoading(true);
    clearTicket();
    const ticketCode = code.trim().toUpperCase();
    try {
      const { data: check } = await api.post('/admin/scanner/verify', { ticket_code: ticketCode, event_id: event.id });
      const decision = check.data;
      if (!decision.ticket) {
        setResult({ type: 'error', message: decision.message });
        return;
      }
      const { data } = await api.get(`/admin/tickets/${ticketCode}`);
      setTicket(data.data.ticket);
      setVerdict(decision);
      if (!decision.valid) setResult({ type: 'error', message: decision.message });
    } catch (err) {
      setResult({ type: 'error', message: failure(err, 'Ticket not found') });
    } finally {
      setLoading(false);
    }
  }

  async function checkIn() {
    setLoading(true);
    try {
      const { data } = await api.post('/admin/tickets/checkin', { ticket_code: ticket.ticket_code, event_id: event.id });
      setTicket(data.data.ticket);
      setVerdict(null);
      setResult({ type: 'success', message: data.message });
    } catch (err) {
      const body = err.response?.data;
      if (body?.data?.ticket) setTicket(body.data.ticket);
      setVerdict(null);
      setResult({ type: 'warn', message: failure(err, 'Check-in failed') });
    } finally {
      setLoading(false);
    }
  }

  function reset() {
    setCode('');
    clearTicket();
  }

  const canCheckIn = Boolean(event && ticket && verdict?.valid && ticket.status === 'valid' && ticket.order_status === 'paid');

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">Ticket Check-in</h1>
        <p className="mt-1 text-sm text-slate-500">Select an event, then use a keyboard scanner or type the ticket code.</p>
      </div>

      <div className="space-y-3 rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
        <label htmlFor="checkin-event-search" className="block text-sm font-semibold text-slate-700">Event</label>
        <input
          id="checkin-event-search"
          type="search"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          disabled={loading}
          placeholder="Search published events"
          maxLength={100}
          className="w-full rounded-lg border border-slate-300 px-4 py-2.5 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
        />
        {events.error && <Alert type="error">{events.error}</Alert>}
        {events.loading && <p className="text-sm text-slate-500">Loading events…</p>}
        {!events.loading && !events.error && !events.items.length && (
          <p className="text-sm text-slate-500">{search.trim() ? 'No published events match your search.' : 'No published events are open for check-in.'}</p>
        )}
        {!!events.items.length && (
          <select
            aria-label="Select event"
            value={event ? String(event.id) : ''}
            onChange={(e) => chooseEvent(e.target.value)}
            disabled={loading}
            className="w-full rounded-lg border border-slate-300 px-4 py-2.5 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
          >
            {(!event || !events.items.some((item) => item.id === event.id)) && <option value={event ? String(event.id) : ''}>{event ? `${event.title} (selected)` : 'Select an event…'}</option>}
            {events.items.map((item) => <option key={item.id} value={item.id}>{item.title} — {formatDateTime(item.start_datetime)}</option>)}
          </select>
        )}
        {events.pages > 1 && (
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <button type="button" disabled={page <= 1 || events.loading || loading} onClick={() => setPage(page - 1)} className="hover:text-orange-700 disabled:opacity-40">← Previous</button>
            <span>Page {page} of {events.pages}</span>
            <button type="button" disabled={page >= events.pages || events.loading || loading} onClick={() => setPage(page + 1)} className="hover:text-orange-700 disabled:opacity-40">Next →</button>
          </div>
        )}
        {!event && !events.loading && !!events.items.length && <p className="text-xs text-slate-500">Select the event you are admitting guests to before looking up a ticket.</p>}
      </div>

      <form onSubmit={lookup} className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
        <label className="mb-1.5 block text-sm font-semibold text-slate-700">Ticket code</label>
        <div className="flex gap-2">
          <input
            value={code}
            onChange={(e) => { setCode(e.target.value); clearTicket(); }}
            disabled={loading}
            placeholder="TCK-XXXX-XXXX-XXXX"
            className="w-full rounded-lg border border-slate-300 px-4 py-3 font-mono text-sm uppercase tracking-wider focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            autoFocus
          />
          <button
            type="submit"
            disabled={loading || !event}
            className="rounded-lg bg-orange-600 px-5 font-bold text-white hover:bg-orange-700 disabled:opacity-60"
          >
            {loading ? '…' : 'Lookup'}
          </button>
        </div>
        {ticket && (
          <button type="button" onClick={reset} className="mt-2 text-xs font-semibold text-slate-400 hover:text-orange-700">
            ✕ Clear
          </button>
        )}
      </form>

      {result && (
        <Alert type={result.type === 'warn' ? 'info' : result.type}>{result.message}</Alert>
      )}

      {ticket && (
        <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
          <div className="flex items-center gap-4 border-b border-slate-100 p-5">
            <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
              <QRCodeSVG value={ticket.ticket_code} size={90} fgColor="#1e293b" />
            </div>
            <div className="min-w-0">
              <p className="font-mono text-sm font-bold text-slate-800">{ticket.ticket_code}</p>
              <div className="mt-1">
                <StatusBadge status={ticket.status} />
              </div>
            </div>
          </div>

          <div className="grid gap-4 p-5 sm:grid-cols-2">
            <Meta label="Event" value={ticket.event_title} />
            <Meta label="When" value={formatDateTime(ticket.event_start)} />
            <TicketAttendeeDetails ticket={ticket}/>
            <Meta label="Ticket type" value={`${ticket.type_name} — ${ticket.booking_ref}`} />
            <Meta label="Venue" value={`${ticket.venue}, ${ticket.city}`} />
            {ticket.checked_in_at && <Meta label="Checked in at" value={ticket.checked_in_at} />}
          </div>

          {!!ticket.attendee_answers?.length&&<section className="border-t border-slate-100 p-5"><h3 className="font-semibold text-slate-800">Attendee registration</h3><AttendeeAnswers answers={ticket.attendee_answers}/></section>}
          {canCheckIn && (
            <div className="border-t border-slate-100 p-5">
              <button
                onClick={checkIn}
                disabled={loading}
                className="w-full rounded-xl bg-orange-600 py-3.5 font-bold text-white transition hover:bg-orange-500 disabled:opacity-60"
              >
                {loading ? 'Processing…' : '✅ Check in this ticket'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Meta({ label, value }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="text-sm font-medium text-slate-800">{value}</p>
    </div>
  );
}

export function TicketAttendeeDetails({ticket}) {
 return <><Meta label="Attendee" value={ticket.attendee_name || ticket.customer_name}/>{ticket.attendee_email&&<Meta label="Attendee email" value={ticket.attendee_email}/>} {ticket.attendee_phone&&<Meta label="Attendee phone" value={ticket.attendee_phone}/>}<Meta label="Booked by" value={`${ticket.customer_name} (${ticket.email})`}/></>;
}
