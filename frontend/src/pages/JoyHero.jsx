import {Link} from 'react-router-dom';
import Icon from '../components/Icon';
import EventVenueLink from '../components/EventVenueLink';
import {formatCurrency,formatEventDates,formatTime} from '../utils/format';
import './joyTheme.css';

// Joy — a warm cream festival page: oversized centered headline, rounded poster,
// pill info chips and a bold Register-now pill button.
export default function JoyHero({event,lowest}) {
 const hasTickets=Number.isFinite(lowest);
 return <section className="joy-hero">
  <div className="booking-container joy-hero-inner">
   <Link className="joy-back" to="/events">← All experiences</Link>
   <span className="joy-eyebrow">{event.category||'Live experience'}</span>
   <h1 className="joy-title">{event.title}</h1>
   {event.summary&&<p className="joy-summary">{event.summary}</p>}
   {event.banner_image&&<figure className="joy-poster"><img src={event.banner_image} alt={event.title+' event banner'}/></figure>}
   <div className="joy-chips">
    <span className="joy-chip"><Icon name="calendar" size={15}/>{formatEventDates(event.start_datetime,event.end_datetime)}</span>
    <span className="joy-chip"><Icon name="clock" size={15}/><span style={{whiteSpace:'pre-line'}}>{event.schedule_text||formatTime(event.start_datetime)}</span></span>
    <span className="joy-chip"><Icon name="pin" size={15}/><EventVenueLink event={event}/></span>
    {hasTickets&&<span className="joy-chip joy-chip-price">{lowest===0?'Free entry':<>From <strong>{formatCurrency(lowest)}</strong></>}</span>}
   </div>
   <a className="joy-cta" href={hasTickets?'#tickets':'#about'}>{hasTickets?'Register now':'Explore the event'}<Icon name="arrow" size={18}/></a>
  </div>
 </section>;
}
