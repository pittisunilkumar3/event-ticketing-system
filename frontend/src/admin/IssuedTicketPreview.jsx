import {useEffect,useRef,useState} from 'react';
import DesignedTicket from '../components/DesignedTicket';
import api from '../api/client';

export default function IssuedTicketPreview({ticket,order,demo,onClose}) {
 const dialog=useRef(null),close=useRef(null);
 const [downloading,setDownloading]=useState(false);
 useEffect(()=>{const previous=document.activeElement;const overflow=document.body.style.overflow;document.body.style.overflow='hidden';close.current?.focus();return()=>{document.body.style.overflow=overflow;previous?.focus();};},[]);
 function keyboard(e){
  if(e.key==='Escape'){e.preventDefault();onClose();}
  if(e.key==='Tab'){const controls=[...dialog.current.querySelectorAll('button,a[href]')].filter(el=>!el.disabled&&el.getClientRects().length);const first=controls[0],last=controls.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
 }
 async function downloadPdf(){
  if(downloading)return;
  setDownloading(true);
  try{
   const response=await api.get(`/admin/orders/${order.id}/tickets/${ticket.id}/pdf`,{responseType:'blob'});
   const url=URL.createObjectURL(response.data);
   const link=document.createElement('a');
   link.href=url;link.download=`ticket-${ticket.ticket_code}.pdf`;link.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(err){
   let message='Unable to render the ticket PDF. Please try again.';
   const data=err.response?.data;
   if(data instanceof Blob){try{message=JSON.parse(await data.text()).message||message;}catch{}}
   else if(data?.message)message=data.message;
   alert(message);
  }finally{setDownloading(false);}
 }
 return <div className="issued-ticket-backdrop"><section className="issued-ticket-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="issued-ticket-title" onKeyDown={keyboard}>
  <header><div><span className="booking-eyebrow">TICKET PREVIEW</span><h2 id="issued-ticket-title">{ticket.attendee_name||order.customer_name}</h2><p>{ticket.type_name} · {order.booking_ref}</p></div><button ref={close} type="button" onClick={onClose} aria-label="Close ticket preview">✕</button></header>
  <div className="issued-ticket-body">{demo&&<p className="issued-ticket-note">Demo ticket · No real payment was collected.</p>}<DesignedTicket design={ticket.design||{}} ticket={ticket} order={order}/></div>
  <footer><span>{ticket.ticket_code}</span><div className="issued-ticket-actions"><button type="button" className="issued-ticket-download" onClick={downloadPdf} disabled={downloading}>{downloading?'Rendering…':'Download PDF'}</button><button type="button" onClick={onClose}>Done</button></div></footer>
 </section></div>;
}
