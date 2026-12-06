import { useEffect, useState } from 'react';

const IAB_UA = /Instagram|FB_IAB|FBAN|FBAV|FBSV|TikTok|musical_ly|WebView.*Line|Line\/\d/i;
const APP_NAME_MATCH = (ua) => {
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/FB_IAB|FBAN|FBAV|FBSV/i.test(ua)) return 'Facebook';
  if (/TikTok|musical_ly/i.test(ua)) return 'TikTok';
  return 'this app';
};

/** Warns when a booking page is opened inside a social-app browser:
    those WebViews abort file uploads and long payment requests mid-flight. */
export default function InAppBrowserWarning() {
  const [show, setShow] = useState(false);
  const [app, setApp] = useState('this app');
  const [android, setAndroid] = useState(false);

  useEffect(() => {
    const ua = navigator.userAgent;
    if (IAB_UA.test(ua)) {
      setApp(APP_NAME_MATCH(ua));
      setAndroid(/Android/i.test(ua));
      setShow(true);
    }
  }, []);

  if (!show) return null;
  const url = window.location.href.replace(/^https?:\/\//, '');
  const chromeIntent = 'intent://' + url + '#Intent;scheme=https;package=com.android.chrome;end';

  return (
    <div className="iab-warning" role="alert">
      <p>
        <strong>Booking tip:</strong> you opened TicketFlow inside the {app} app browser,
        which often cancels uploads and payments midway.
      </p>
      {android ? (
        <a className="iab-warning-open" href={chromeIntent}>Open in Chrome to book reliably</a>
      ) : (
        <p>Tap the ••• or ⧉ menu at the top and choose <strong>Open in Safari / Chrome</strong>, then continue your booking.</p>
      )}
    </div>
  );
}
