import crypto from 'crypto';

/**
 * Generate SHA-256 hash of file content for duplicate detection
 * @param {string} content - File content as string
 * @returns {string} - Hex-encoded hash
 */
export function generateFileHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Generate composite hash for transaction deduplication
 * Uses: Date (normalized to YYYY-MM-DD) + Amount (2 decimals) + Description (lowercase, trimmed)
 * @param {string} date - ISO date string (YYYY-MM-DD)
 * @param {number} amount - Transaction amount
 * @param {string} description - Transaction description
 * @param {number} [occurrence] - 1 for the first such transaction in a file, 2 for the second, …
 *   The first keeps the original hash, so rows stored by older versions still match.
 * @returns {string} - Hex-encoded hash
 */
export function generateTxHash(date, amount, description, occurrence = 1) {
  const suffix = occurrence > 1 ? `|#${occurrence}` : '';
  const composite = `${date.split('T')[0]}|${amount.toFixed(2)}|${description.trim().toLowerCase()}${suffix}`;
  return crypto.createHash('sha256').update(composite).digest('hex');
}

/**
 * Hash the transactions of one file, numbering identical ones so that two equal
 * payments on the same day are both kept while a re-upload still matches.
 * @param {Array<{date: string, amount: number, description: string}>} transactions
 * @returns {string[]} - One hash per transaction, in order
 */
export function hashTransactions(transactions) {
  const seen = new Map();
  return transactions.map(({ date, amount, description }) => {
    const base = generateTxHash(date, amount, description);
    const occurrence = (seen.get(base) || 0) + 1;
    seen.set(base, occurrence);
    return occurrence === 1 ? base : generateTxHash(date, amount, description, occurrence);
  });
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TIME_TAIL = '(?=$|[\\sT,|])';
const ISO_DATE = new RegExp(`^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})${TIME_TAIL}`);
const NUMERIC_DATE = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})${TIME_TAIL}`);
const NAMED_DATE = new RegExp(`^(\\d{1,2})[-/. ]?([a-z]{3,9})[-/., ]*(\\d{4}|\\d{2})${TIME_TAIL}`, 'i');

/**
 * Parse a statement date to ISO (YYYY-MM-DD). A time after the date is ignored.
 * Accepts DD/MM/YYYY (also with - or .), YYYY-MM-DD, DD MMM YYYY and DD-MMM-YY.
 * @param {string} dateStr
 * @param {boolean} [monthFirst] - Read numeric dates as MM/DD/YYYY
 * @returns {string}
 */
export function parseDate(dateStr, monthFirst = false) {
  const text = String(dateStr).trim();
  let y, m, d, match;
  if ((match = ISO_DATE.exec(text))) {
    [, y, m, d] = match;
  } else if ((match = NUMERIC_DATE.exec(text))) {
    [d, m] = monthFirst ? [match[3], match[1]] : [match[1], match[3]];
    y = match[4];
  } else if ((match = NAMED_DATE.exec(text))) {
    [, d, m, y] = match;
    m = MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1;
  }
  [y, m, d] = [Number(y), Number(m), Number(d)];
  if (y < 100) y += 2000;

  // Day 0 of the next month is the last day of this one.
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate())) {
    throw new Error(`Invalid date: ${dateStr}`);
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Which order a numeric date proves: 'day' (25/12), 'month' (12/25) or null (05/06). */
export function dateOrderEvidence(dateStr) {
  const match = NUMERIC_DATE.exec(String(dateStr).trim());
  if (!match) return null;
  const [a, b] = [Number(match[1]), Number(match[3])];
  if (a > 12 && b <= 12) return 'day';
  if (b > 12 && a <= 12) return 'month';
  return null;
}

// 1234.56, .50, or comma groups in Indian (1,23,456) or western (123,456) style.
const AMOUNT_RE = /^[+-]?(?:\d+|\d{1,3}(?:,\d{2,3})*,\d{3})?(?:\.\d*)?$/;

/**
 * Parse amount string (removes commas, converts to float)
 * @param {string} amountStr - Amount string (e.g., "1,234.56")
 * @returns {number} - Parsed amount
 */
export function parseAmount(amountStr) {
  const text = String(amountStr).trim();
  const amount = AMOUNT_RE.test(text) ? parseFloat(text.replace(/,/g, '')) : NaN;

  if (isNaN(amount)) {
    throw new Error(`Invalid amount: ${amountStr}`);
  }

  return amount;
}

/**
 * Parse an amount cell that may carry ₹/Rs/INR, a sign, parentheses or a Cr/Dr marker.
 * @param {string} cell
 * @returns {{ amount: number, sign: ''|'+'|'-', marker: 'cr'|'dr'|null }} - amount is never negative
 */
export function parseMoney(cell) {
  let marker = null;
  let sign = '';
  const text = String(cell)
    .replace(/\u2212/g, '-')
    .replace(/₹|rs\.?|inr/gi, '')
    .trim()
    .replace(/^(cr|dr)[.\s]+|\s*\(?(cr|dr)\.?\)?$/i, (_, a, b) => { marker = (a || b).toLowerCase(); return ''; })
    .replace(/^\((.*)\)$/, (_, inner) => { sign = '-'; return inner; })
    .trim()
    .replace(/^([+-])\s*|\s*(-)$/, (_, a, b) => { sign = a || b; return ''; });
  if (/^[+-]/.test(text)) throw new Error(`Invalid amount: ${cell}`);
  return { amount: parseAmount(text), sign, marker };
}
