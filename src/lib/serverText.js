import { PAYMENT_WORDS } from "./notificationText";

/**
 * Text written by the server (error and success messages), made safe to show.
 *
 * The backend writes its messages for the website, so some mention refunds,
 * payments or renting ("Your refund request has been sent to our team"). The
 * app never shows payment wording (Google Play rule, see README), so such text
 * is replaced with a neutral line. Every screen shows server text through this;
 * `src/i18n/appText.test.js` checks that none shows it directly.
 */
export const serverText = (t, text, fallbackKey = "mobile.errors.generic") =>
  text && !PAYMENT_WORDS.test(text) ? text : t(fallbackKey);
