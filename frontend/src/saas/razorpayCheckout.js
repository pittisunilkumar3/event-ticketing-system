const SCRIPT='https://checkout.razorpay.com/v1/checkout.js',SCRIPT_TIMEOUT_MS=20000;
let checkoutScript;
export function loadCheckout(){
 if(window.Razorpay)return Promise.resolve();
 if(!checkoutScript){
  const script=document.createElement('script');
  let timer,rejectLoad;
  // A stalled or empty download must not leave "Preparing payment…" on screen forever.
  const unload=message=>{clearTimeout(timer);checkoutScript=null;script.onload=script.onerror=null;script.remove();if(message)rejectLoad(new Error(message));};
  checkoutScript=new Promise((resolve,reject)=>{
   rejectLoad=reject;
   script.onload=()=>{if(typeof window.Razorpay==='function'){clearTimeout(timer);resolve();}else unload('Unable to load payment checkout. Please try again.');};
   script.onerror=()=>unload('Unable to load payment checkout. Please try again.');
  });
  timer=setTimeout(()=>unload('The payment window took too long to open. Check your connection and try again.'),SCRIPT_TIMEOUT_MS);
  script.src=SCRIPT;document.head.appendChild(script);
 }
 return checkoutScript;
}
