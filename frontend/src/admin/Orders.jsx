import { useEffect, useState, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../api/client';
import { Spinner, Alert } from '../components/ui';
import {formatBookingDateTime, formatDateTime, formatCurrency, StatusBadge } from '../utils/format';
import TicketBookings from './TicketBookings';

export default function Orders() {
  const [params,setParams]=useSearchParams();
  const tickets=params.get('view')==='tickets';
  function switchView(view){const next=new URLSearchParams(params);if(view==='tickets')next.set('view','tickets');else next.delete('view');next.delete('page');setParams(next);}
  return <div><h1 className="text-2xl font-extrabold text-slate-900">Orders</h1><div className="orders-view-switch" role="group" aria-label="Booking view"><button type="button" aria-pressed={!tickets} onClick={()=>switchView('orders')}>By order</button><button type="button" aria-pressed={tickets} onClick={()=>switchView('tickets')}>Individual tickets</button></div>{tickets?<TicketBookings/>:<OrdersList/>}</div>;
}


// Compact page list: 1 … brackets … around the current page, so long runs stay on one line.
function pageWindow(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out = [1];
  if (page > 3) out.push("…");
  for (let p = Math.max(2, page - 1); p <= Math.min(pages - 1, page + 1); p += 1) out.push(p);
  if (page < pages - 2) out.push("…");
  out.push(pages);
  return out;
}
function OrdersList() {
  const [params, setParams] = useSearchParams();
  const eventId = params.get('event_id') || '';
  const bookingGroup=params.get('booking_group')==='test'?'test':'real';
  const [separated,setSeparated]=useState(false);
  const [organization,setOrganization]=useState('');
  const [orders, setOrders] = useState([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rowBusy, setRowBusy] = useState('');
  const [rowMsg, setRowMsg] = useState({});
  const [filesFor, setFilesFor] = useState(null);
  const [filesData, setFilesData] = useState(null);
  const [filesErr, setFilesErr] = useState('');
  const [filesBusy, setFilesBusy] = useState('');

  const openFiles = async (o) => {
    setFilesFor(o); setFilesData(null); setFilesErr('');
    try { const r = await api.get(`/admin/orders/${o.id}/files`); setFilesData(r.data.data); }
    catch (e) { setFilesErr(e.response?.data?.message || 'Failed to load files'); }
  };
  const grab = async (url, name, justView) => {
    setFilesBusy(url);
    try {
      const r = await api.get(url, { responseType: 'blob' });
      const u = URL.createObjectURL(r.data);
      if (justView) { window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 120000); }
      else { const a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
    } catch { alert('Could not open this file. Please try again.'); }
    finally { setFilesBusy(''); }
  };

  const resendEmail = async (o) => {
    setRowBusy('mail' + o.id); setRowMsg(m => ({ ...m, [o.id]: '' }));
    try { const r = await api.post(`/admin/orders/${o.id}/resend-confirmation`); setRowMsg(m => ({ ...m, [o.id]: '\u2713 ' + r.data.message })); }
    catch (e) { setRowMsg(m => ({ ...m, [o.id]: '\u2717 ' + (e.response?.data?.message || 'Failed to send') })); }
    finally { setRowBusy(''); }
  };
  const sendPayLink = async (o) => {
    setRowBusy('pay' + o.id); setRowMsg(m => ({ ...m, [o.id]: '' }));
    try { const r = await api.post(`/admin/orders/${o.id}/resend-payment-link`); setRowMsg(m => ({ ...m, [o.id]: '\u2713 ' + r.data.message })); }
    catch (e) { setRowMsg(m => ({ ...m, [o.id]: '\u2717 ' + (e.response?.data?.message || 'Failed to send') })); }
    finally { setRowBusy(''); }
  };

  const load = useCallback(async (signal) => {
    try {
      setLoading(true);
      setError('');
      const { data } = await api.get('/admin/orders', {
        signal,
        params: { booking_group:bookingGroup, event_id: eventId || undefined, search: search || undefined, status: status || undefined, limit: 20, page: pagination.page },
      });
      if(signal?.aborted)return;
      setSeparated(data.data.separate_test_bookings);
      setOrganization(data.data.organization_name);
      setOrders(data.data.orders);
      setPagination(data.data.pagination);
    } catch (err) {
      if(signal?.aborted)return;
      setOrders([]);
      setError(err.response?.data?.message || 'Failed to load orders');
    } finally {
      if(!signal?.aborted)setLoading(false);
    }
  }, [search, status, pagination.page, eventId, bookingGroup]);

  useEffect(() => {
    const controller=new AbortController();
    const t = setTimeout(()=>load(controller.signal), search ? 350 : 0);
    return () => {clearTimeout(t);controller.abort();};
  }, [load, search]);

  return (
    <div className="space-y-5">
      {separated&&<p className="text-sm text-slate-500">{organization} · {bookingGroup==='test'?'Test and demo bookings — no real payments collected.':'Real bookings only. Test and demo records are kept separately.'}</p>}
      {eventId && <div className="flex items-center gap-4 text-sm"><Link className="font-semibold text-orange-700" to={`/admin/events/${eventId}`}>← Back to event</Link><span>Showing this event’s bookings</span><button className="underline" onClick={() => { setParams({}); setPagination(p => ({ ...p, page: 1 })); }}>Show all orders</button></div>}

      <div className="flex flex-wrap gap-3">
        {separated&&<select aria-label="Booking type" value={bookingGroup} onChange={e=>{const next=new URLSearchParams(params);if(e.target.value==='test')next.set('booking_group','test');else next.delete('booking_group');setParams(next);setPagination(p=>({...p,page:1}));}} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"><option value="real">Real bookings</option><option value="test">Test & demo</option></select>}
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPagination((p) => ({ ...p, page: 1 }));
          }}
          placeholder="🔍 Search ref, name, email…"
          className="w-72 rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-orange-500 focus:outline-none"
        />
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPagination((p) => ({ ...p, page: 1 }));
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
        >
          <option value="">All statuses</option>
          <option value="paid">Paid</option>
          <option value="pending">Pending</option>
          <option value="cancelled">Cancelled</option>
          <option value="refunded">Refunded</option>
        </select>
        <span className="self-center text-sm text-slate-400">{pagination.total} order(s)</span>
      </div>

      {error && <Alert>{error}</Alert>}

      {loading ? (
        <Spinner />
      ) : error ? null : orders.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center"><h2 className="text-lg font-bold text-slate-900">{search||status||eventId?'No matching orders':separated&&bookingGroup==='real'?'No real bookings yet':'No orders found'}</h2><p className="mt-2 text-sm text-slate-500">{separated&&bookingGroup==='test'?'No test or demo bookings match these filters.':'Customer bookings for this organization will appear here.'}</p></div>
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-3">S.No</th>
                <th className="px-3 py-3">Reference</th>
                <th className="px-3 py-3">Customer</th>
                <th className="px-3 py-3">Event</th>
                <th className="px-3 py-3">Tickets</th>
                <th className="px-3 py-3">Total</th>
                <th className="px-3 py-3">Date</th>
                <th className="px-5 py-3 text-right">Status</th>
                <th className="px-5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((o, index) => (
                <tr key={o.id} className="cursor-pointer hover:bg-slate-50">
                  <td className="whitespace-nowrap px-3 py-3 text-xs font-semibold text-slate-400 tabular-nums">{(pagination.page - 1) * 20 + index + 1}</td>
                  <td className="px-3 py-3">
                    <Link to={`/admin/orders/${o.id}`} className="font-mono text-xs font-bold text-orange-700 hover:underline">
                      {o.booking_ref}
                    </Link>
                  </td>
                  <td className="px-3 py-3">
                    <p className="font-medium text-slate-800">{o.customer_name}</p>
                    <p className="text-xs text-slate-500">{o.email}</p>
                  </td>
                  <td className="max-w-[180px] truncate px-3 py-3 text-slate-600">{o.event_title}</td>
                  <td className="px-3 py-3 text-slate-600">{o.ticket_count}</td>
                  <td className="px-3 py-3 font-bold">{formatCurrency(o.total_amount,o.currency)}</td>
                  <td className="px-3 py-3 text-xs text-slate-500">{formatBookingDateTime(o.created_at)}</td>
                  <td className="px-5 py-3 text-right">
                    <StatusBadge status={o.status} />
                    {separated&&['mock','razorpay_test'].includes(o.payment_method)&&<p className="mt-1 text-xs text-slate-500">{o.payment_method==='mock'?'Demo booking':'Test payment'}</p>}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex flex-col items-start gap-1.5">
                      <button type="button" onClick={() => openFiles(o)} className="text-xs font-semibold text-slate-700 hover:underline">Files</button>
                      {o.status==='paid'&&<button type="button" disabled={rowBusy==='mail'+o.id} onClick={() => resendEmail(o)} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50">{rowBusy==='mail'+o.id?'Sending\u2026':'Resend email'}</button>}
                      {((o.status==='pending'&&/^razorpay/.test(o.payment_method||''))||o.payment_retryable)&&<button type="button" disabled={rowBusy==='pay'+o.id} onClick={() => sendPayLink(o)} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50">{rowBusy==='pay'+o.id?'Sending\u2026':'Resend payment link'}</button>}
                      {rowMsg[o.id]&&<p className={"max-w-[220px] text-xs " + (rowMsg[o.id].startsWith('\u2713')?'text-emerald-700':'text-red-600')}>{rowMsg[o.id]}</p>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {filesFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => setFilesFor(null)}>
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div><h2 className="text-lg font-bold text-slate-900">Files · {filesFor.booking_ref}</h2><p className="text-sm text-slate-500">{filesFor.customer_name} · {filesFor.event_title}</p></div>
              <button type="button" onClick={() => setFilesFor(null)} className="text-slate-400 hover:text-slate-600" aria-label="Close">✕</button>
            </div>
            {filesErr && <p className="mt-4 text-sm text-red-600">{filesErr}</p>}
            {!filesData && !filesErr && <p className="mt-4 text-sm text-slate-500">Loading files…</p>}
            {filesData && (
              <div className="mt-4 space-y-5">
                <section>
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-400">Ticket PDFs</h3>
                  {filesData.tickets.length === 0 ? <p className="mt-2 text-sm text-slate-500">No tickets issued yet.</p> : (
                    <ul className="mt-2 space-y-2">
                      {filesData.tickets.map(t => (
                        <li key={t.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3">
                          <div><p className="font-mono text-xs font-bold text-slate-800">{t.ticket_code}</p><p className="text-xs text-slate-500">{t.attendee_name || '—'}</p></div>
                          <div className="flex shrink-0 gap-3">
                            <button type="button" disabled={filesBusy===t.pdf_url} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50" onClick={() => grab(t.pdf_url, 'ticket-' + t.ticket_code + '.pdf', true)}>{filesBusy===t.pdf_url?'Preparing…':'View'}</button>
                            <button type="button" disabled={filesBusy===t.pdf_url} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50" onClick={() => grab(t.pdf_url, 'ticket-' + t.ticket_code + '.pdf')}>Download</button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section>
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-400">Booking attachments</h3>
                  {filesData.orderFiles.length === 0 ? <p className="mt-2 text-sm text-slate-500">No uploaded files on this booking.</p> : (
                    <ul className="mt-2 space-y-2">
                      {filesData.orderFiles.map((f, i) => (
                        <li key={i} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3">
                          <div><p className="text-sm font-medium text-slate-800">{f.file_name}</p><p className="text-xs text-slate-500">{f.label} · {Math.max(1, Math.ceil(f.size/1024))} KB</p></div>
                          <div className="flex shrink-0 gap-3">
                            <button type="button" disabled={filesBusy===f.url} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50" onClick={() => grab(f.url, f.file_name, true)}>View</button>
                            <button type="button" disabled={filesBusy===f.url} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50" onClick={() => grab(f.url, f.file_name)}>Download</button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section>
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-400">Attendee attachments</h3>
                  {filesData.attendeeFiles.length === 0 ? <p className="mt-2 text-sm text-slate-500">No attendee uploads on this booking.</p> : (
                    <ul className="mt-2 space-y-2">
                      {filesData.attendeeFiles.map((f, i) => (
                        <li key={i} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3">
                          <div><p className="text-sm font-medium text-slate-800">{f.file_name}</p><p className="text-xs text-slate-500">{f.attendee_name} · {f.label} · {Math.max(1, Math.ceil(f.size/1024))} KB</p></div>
                          <div className="flex shrink-0 gap-3">
                            <button type="button" disabled={filesBusy===f.url} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50" onClick={() => grab(f.url, f.file_name, true)}>View</button>
                            <button type="button" disabled={filesBusy===f.url} className="text-xs font-semibold text-orange-700 hover:underline disabled:opacity-50" onClick={() => grab(f.url, f.file_name)}>Download</button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>
      )}

      {pagination.pages > 1 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            disabled={pagination.page <= 1}
            onClick={() => setPagination((prev) => ({ ...prev, page: prev.page - 1 }))}
            className="h-9 rounded-lg bg-white px-3 text-sm font-semibold text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50 disabled:opacity-40"
          >
            Previous
          </button>
          {pageWindow(pagination.page, pagination.pages).map((p, i) =>
            p === "…" ? (
              <span key={"gap" + i} className="px-1 text-sm text-slate-400">…</span>
            ) : (
              <button
                key={p}
                onClick={() => setPagination((prev) => ({ ...prev, page: p }))}
                className={`h-9 w-9 rounded-lg text-sm font-semibold ${
                  p === pagination.page ? 'bg-orange-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50'
                }`}
              >
                {p}
              </button>
            )
          )}
          <button
            type="button"
            disabled={pagination.page >= pagination.pages}
            onClick={() => setPagination((prev) => ({ ...prev, page: prev.page + 1 }))}
            className="h-9 rounded-lg bg-white px-3 text-sm font-semibold text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50 disabled:opacity-40"
          >
            Next
          </button>
          <span className="ml-2 text-sm text-slate-500">Page {pagination.page} of {pagination.pages}</span>
        </div>
      )}
    </div>
  );
}
