import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../api/client';
import Icon from '../components/Icon';

export default function MyBookings() {
  const [params] = useSearchParams();
  const [reference, setReference] = useState(params.get('ref') || '');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  async function handleSubmit(e) {
    e.preventDefault();
    const clean = reference.trim().toUpperCase();
    if (!clean || !email.trim() || checking) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setMessage('');
    setChecking(true);
    try {
      const {data} = await api.post(`/bookings/${encodeURIComponent(clean)}/access-link`, {email: email.trim()}, { signal: controller.signal });
      if (!controller.signal.aborted) setMessage(data.message);
    } catch (err) {
      if (!controller.signal.aborted) setError(err.response?.status === 429 ? 'Too many requests. Please wait before requesting another link.' : 'We couldn’t request a link right now. Please try again.');
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  return (
    <main className="customer-page lookup-page">
      <div className="customer-container">
        <Link className="customer-back" to="/events">← Back to events</Link>
        <div className="lookup-layout">
          <section className="lookup-story">
            <p className="customer-eyebrow">YOUR PLANS, ALL TOGETHER</p>
            <h1>Your next memory.<br/><span>Right here.</span></h1>
            <p>Find your booking, get your tickets, and get ready for the good part.</p>
            <div className="lookup-ticket" aria-hidden="true"><div><Icon name="ticket" size={25}/><span>GOOD TIMES AHEAD</span></div><strong>Keep the plans.<br/>Bring the excitement.</strong><footer><span>YOUR TICKET TO BEING THERE</span><Icon name="arrow" size={24}/></footer></div>
            <span className="lookup-story-note"><Icon name="calendar" size={17}/> From the first plan to the front door.</span>
          </section>
          <section className="lookup-form-panel" aria-labelledby="lookup-title">
            <span className="customer-icon"><Icon name="search" size={25}/></span>
            <h2 id="lookup-title">Find my booking</h2>
            <p>Enter your booking reference and the email used for the booking. We’ll email a private access link.</p>
            <form onSubmit={handleSubmit} className="customer-form">
              <label htmlFor="booking-reference">Booking reference</label>
              <input id="booking-reference" className="reference-input" type="text" value={reference} onChange={e => { setReference(e.target.value); setError(''); setMessage(''); }} placeholder="TKT-XXXXXXXX" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={100} required disabled={checking} aria-invalid={Boolean(error)} aria-describedby="reference-help"/>
              <p id="reference-help" className="customer-field-help">A reference alone cannot reveal your booking or tickets.</p>
              <label htmlFor="booking-email">Booking email</label>
              <input id="booking-email" className="reference-input" type="email" value={email} onChange={e => { setEmail(e.target.value); setError(''); setMessage(''); }} autoComplete="email" maxLength={254} required disabled={checking}/>
              {error && <p id="reference-error" className="customer-alert" role="alert">{error}</p>}
              {message && <p className="customer-field-help" role="status">{message}</p>}
              <button className="customer-button" disabled={checking || !reference.trim() || !email.trim()}>{checking ? 'Requesting link…' : 'Email my secure link'}<Icon name="arrow" size={18}/></button>
            </form>
            <div className="lookup-help"><Icon name="mail" size={20}/><div><h3>Need help finding your booking?</h3><p>Check your booking email and spam folder. If no email was collected, contact the organizer. Keep private links and ticket QR codes confidential.</p></div></div>
            <Link to="/events" className="customer-text-link">Still making plans? Explore events <Icon name="arrow" size={16}/></Link>
          </section>
        </div>
      </div>
    </main>
  );
}
