import fs from "fs";
import path from "path";
import en from "./locales/en";
import { cancelReasonLabel, rentalStatusLabel } from "@/lib/rentalLabels";

/**
 * Google Play rule (see README): no payment, price or renting-to-pay wording in
 * the app. Every app screen reuses some website strings, so this checks the
 * text each screen actually uses, not just the app's own `mobile.*` group.
 */
const PAYMENT =
  /\bpay|paid\b|payment|price|\bRs\b|easypaisa|refund|\bbuy|purchase|rent it|to rent\b|rent now/i;

const lookup = (key) => key.split(".").reduce((node, part) => node?.[part], en);
const t = (key) => lookup(key) ?? key;

const screenFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return screenFiles(full);
    return /\.jsx?$/.test(entry.name) ? [full] : [];
  });

const files = [...screenFiles("src/app"), ...screenFiles("src/components")].filter(
  (f) => !/\.test\.jsx?$/.test(f),
);

describe("app text has no payment wording (Google Play rule)", () => {
  test.each(files)("%s", (file) => {
    const source = fs.readFileSync(file, "utf8");
    const keys = [...source.matchAll(/\bt\(\s*["']([\w.]+)["']/g)].map((m) => m[1]);
    const offending = keys.filter((key) => {
      const value = lookup(key);
      return PAYMENT.test(typeof value === "string" ? value : JSON.stringify(value ?? ""));
    });
    expect(offending).toEqual([]);
  });

  // The server writes its messages for the website ("Your refund request has
  // been sent…"), so the app shows them only through serverText(), which swaps
  // payment wording for a neutral line.
  test("server messages are only shown through serverText()", () => {
    // http.js builds the messages; serverText and notificationText filter them;
    // Toast.jsx only draws what it's given.
    const all = screenFiles("src").filter(
      (f) =>
        !/\.test\.jsx?$/.test(f) &&
        !/(lib[\\/](http|serverText|notificationText)|ui[\\/]Toast)\.jsx?$/.test(f),
    );
    const offending = all.flatMap((file) => {
      const source = fs.readFileSync(file, "utf8");
      const lineOf = (index) => source.slice(0, index).split("\n").length;
      const found = [];
      // Any `x.message` / `x?.message`, unless filtered or only matched against
      // (whitespace and line breaks allowed, as Prettier may split the call).
      for (const m of source.matchAll(/[\w$]+\??\.message\b/g)) {
        const before = source.slice(Math.max(0, m.index - 60), m.index);
        const after = source.slice(m.index + m[0].length, m.index + m[0].length + 6);
        if (/(serverText\(\s*t,|\.test\()\s*[\w$.?]*$/.test(before)) continue;
        if (/^\s*(&&|\?)/.test(after)) continue; // only checks there is one
        found.push(`${file}:${lineOf(m.index)}  ${m[0]}`);
      }
      // A toast showing a bare `message` (a server success message).
      for (const m of source.matchAll(/toast\.show\(\s*message\b/g)) {
        found.push(`${file}:${lineOf(m.index)}  toast.show(message`);
      }
      return found;
    });
    expect(offending).toEqual([]);
  });

  test("rental statuses and cancel reasons are reworded for unpaid states", () => {
    for (const status of Object.keys(en.library.status)) {
      expect(rentalStatusLabel(t, status)).not.toMatch(PAYMENT);
    }
    for (const reason of Object.keys(en.library.cancelReason)) {
      expect(cancelReasonLabel(t, reason)).not.toMatch(PAYMENT);
    }
  });
});
