// Reserves the booking and returns the checkout to pay for. A request that died
// without a response is resent: the server treats repeats of one request key as
// the same booking.
export async function submitOrder(api, payload, attachments) {
  let body = payload;
  const multipart = attachments.length > 0;
  if (multipart) {
    body = new FormData();
    body.append('booking', JSON.stringify(payload));
    for (const f of attachments) body.append(f.name, f.file);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await api.post('/orders', body, multipart ? { headers: { 'Content-Type': 'multipart/form-data' } } : undefined);
      return response.data.data;
    } catch (err) {
      if (err.response || attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}
