import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {createServer} from 'vite';
const server=await createServer({plugins:[{name:'checkout-api-stub',enforce:'pre',load(id){if(id.endsWith('/src/api/client.js'))return 'export default {};';}}],server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'});
try {
 const {submitOrder}=await server.ssrLoadModule('/src/pages/checkoutSubmit.js');
 const {CheckoutPageView}=await server.ssrLoadModule('/src/pages/Checkout.jsx');
 const items=[{ticket_type_id:1,qty:1,name:'Explorer pass',price:999}];
 const reservation={attendees:[{name:'Saved attendee'}],items,paid:false,order:{booking_ref:'TKT-TESTING',customer_name:'Booker',email:'booker@example.test',total_amount:'999.00',subtotal_amount:'999.00',discount_amount:0,currency:'INR'},tickets:[],payment:{id:'pay_1',status:'pending',can_pay:true,order_id:'order_test',amount:99900,currency:'INR'}};
 const response={status:201,data:{success:true,message:'Complete payment to confirm your booking.',data:reservation}};
 let sent;
 const pending=await submitOrder({post:async(url,body)=>{sent={url,body};return response;}},{event_id:1,items:[]},[]);
 assert.equal(sent.url,'/orders');
 assert.equal(pending,reservation,'the reservation itself is returned, not the API envelope around it');
 // The view is what the customer sees the moment the reservation exists: the envelope used to blank the page here.
 const data={event:{title:'Saved event'},payment:{configured:true,has_webhook_secret:true,mode:'live'}};
 const html=renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(CheckoutPageView,{data,items,people:{},pending,busy:true,editLink:'/events/saved-event?tickets=1%3A1',total:999,count:1})));
 assert.match(html,/TKT-TESTING/);assert.match(html,/Saved attendee/);assert.match(html,/Preparing payment/);
 // A lapsed booking is payable again once the organizer sends a retry link; without one it only offers a fresh start.
 const lapsed={...reservation,order:{...reservation.order,status:'cancelled'},payment:{...reservation.payment,status:'expired'}};
 const view=pending=>renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(CheckoutPageView,{data,items,people:{},pending,busy:false,editLink:'/events/saved-event?tickets=1%3A1',total:999,count:1})));
 const primary=html=>html.match(/<button[^>]*booking-primary[^>]*>/)[0];
 const retry=view({...lapsed,payment:{...lapsed.payment,can_pay:true}});
 assert.match(retry,/Pay securely/);assert.match(retry,/same tickets are confirmed/);assert.doesNotMatch(retry,/Start a new booking/);assert.doesNotMatch(primary(retry),/disabled/);
 const dead=view({...lapsed,payment:{...lapsed.payment,can_pay:false}});
 assert.match(dead,/Start a new booking/);assert.match(primary(dead),/disabled=/,'a lapsed booking without a retry link cannot be paid');
 let attempts=0;
 const dropped=await submitOrder({post:async()=>{attempts++;if(attempts===1)throw new Error('Network Error');return response;}},{event_id:1,items:[]},[]);
 assert.equal(dropped,reservation);assert.equal(attempts,2,'a request that died without a response is resent once');
 attempts=0;
 await assert.rejects(submitOrder({post:async()=>{attempts++;throw {response:{status:400,data:{message:'Sold out'}}};}},{event_id:1,items:[]},[]),error=>error.response?.status===400&&error.response.data.message==='Sold out');
 assert.equal(attempts,1,'an answered request is not repeated');
 console.log('PASS order submission hands the reservation (not the API envelope) to the payment step, the pending checkout renders, dropped requests are resent and answered ones are not.');
} finally {await server.close();}
