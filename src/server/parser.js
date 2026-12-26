import Papa from 'papaparse';
import { parseDate, parseMoney, dateOrderEvidence } from './utils.js';

/** The file is not a statement we can read; the message is safe to show to the user. */
export class CsvFormatError extends Error {}

// Longest first: a `~|~` file also contains `~` and `|`.
const DELIMITERS = ['~|~', '~', '\t', ';', '|', ','];

// Header names per role, best match first. Compared after normaliseHeader().
const HEADERS = {
  date: [
    'transaction date', 'txn date', 'trans date', 'tran date', 'trxn date', 'date of transaction',
    'transaction date time', 'transaction date and time', 'purchase date', 'date', 'date time', 'date and time',
    'posting date', 'posted date', 'post date', 'value date',
  ],
  description: [
    'description', 'transaction description', 'txn description', 'transaction details', 'txn details', 'details',
    'narration', 'particulars', 'transaction particulars', 'merchant', 'merchant name', 'payee', 'remarks',
    'transaction remarks',
  ],
  amount: [
    'inr', 'billed amount', 'billing amount', 'amount', 'amt', 'transaction amount', 'txn amount',
    'transaction amt', 'txn amt', 'amount dr cr', 'amount cr dr',
  ],
  debit: ['debit', 'debits', 'debit amount', 'debit amt', 'dr', 'dr amount', 'withdrawal', 'withdrawals', 'withdrawal amount', 'withdrawal amt'],
  credit: ['credit', 'credits', 'credit amount', 'credit amt', 'cr', 'cr amount', 'deposit', 'deposits', 'deposit amount', 'deposit amt'],
  // A column that exists to mark credits (blank = debit), and one that may or may not.
  flag: ['debit credit', 'credit debit', 'dr cr', 'cr dr', 'debit credit indicator', 'dr cr indicator'],
  type: ['type', 'transaction type', 'txn type'],
};
// Cheap test before splitting a line: every usable header has both. Near misses are only
// collected for the error message, and only near the top, to keep big files fast.
const HEADER_HINT = /(?=.*date).*(am(oun)?t|inr|₹|debit|withdrawal|\bdr\b)/i;
const NEAR_MISS_LINES = 200;

const TYPE_CREDIT = /^(cr|credit|c)\.?$/i;
const TYPE_DEBIT = /^(dr|debit|d)\.?$/i;

/** "Debit /Credit" -> "debit credit", "Amount (in Rs.)" -> "amount", "Amount (USD)" -> "amount usd" */
function normaliseHeader(cell) {
  const words = cell.toLowerCase().replace(/₹/g, ' inr ').replace(/&/g, ' and ').match(/[a-z0-9]+/g) || [];
  const rest = words.filter(w => !['in', 'rs', 'inr', 'rupees'].includes(w));
  return rest.length ? rest.join(' ') : (words.includes('inr') ? 'inr' : '');
}

/** Column index per role; null when the row is not a usable header. */
function mapColumns(cells) {
  const names = cells.map(normaliseHeader);
  const columns = {};
  for (const [role, synonyms] of Object.entries(HEADERS)) {
    const name = synonyms.find(s => names.includes(s));
    if (name !== undefined) columns[role] = names.indexOf(name);
  }
  // "Amount" next to "Amount (INR)": take the rupee one. Two we can't tell apart: take neither.
  if (columns.amount !== undefined) {
    const same = names.flatMap((n, i) => (n === names[columns.amount] ? [i] : []));
    if (same.length > 1) {
      const inr = same.filter(i => /₹|\binr\b|\brs\b/i.test(cells[i]));
      columns.amount = inr.length === 1 ? inr[0] : undefined;
    }
  }
  return columns;
}

// Either separate debit and credit columns, or one amount column. An amount plus only one
// of the two is ambiguous, so it doesn't count.
const hasSplit = c => c.debit !== undefined && c.credit !== undefined;
const hasAmount = c => hasSplit(c) || (c.amount !== undefined && c.debit === undefined && c.credit === undefined);
const isComplete = c => c.date !== undefined && c.description !== undefined && hasAmount(c);

/**
 * Find the header row, its delimiter and the columns we need.
 * @param {string[]} lines
 * @returns {{ headerIndex: number, delimiter: string, columns: object }}
 */
function findHeader(lines) {
  let closest = { score: 0, cells: [] };
  for (let headerIndex = 0; headerIndex < lines.length; headerIndex++) {
    const line = lines[headerIndex];
    if (headerIndex >= NEAR_MISS_LINES && !HEADER_HINT.test(line)) continue;
    for (const delimiter of DELIMITERS) {
      if (!line.includes(delimiter)) continue;
      const cells = (Papa.parse(line, { delimiter }).data[0] || []).map(c => c.trim());
      const columns = mapColumns(cells);
      if (isComplete(columns)) return { headerIndex, delimiter, columns };
      const score = Object.keys(columns).length;
      if (score > closest.score) closest = { score, cells };
    }
  }
  const found = closest.cells.filter(Boolean).slice(0, 12).map(c => c.slice(0, 40)).join(', ');
  throw new CsvFormatError(
    'Could not find a header row with date, description and amount columns. ' +
    (found ? `Closest row has: ${found}.` : 'No known column names were found.')
  );
}

/**
 * Extract statement metadata from header section
 * @param {string} fileContent - Full CSV content
 * @param {number} headerIndex - Index of header row
 * @returns {object} - { statementDate, periodStart, periodEnd }
 */
export function extractStatementMetadata(fileContent, headerIndex) {
  const lines = fileContent.split(/\r?\n/).slice(0, headerIndex);

  let statementDate = null;

  // Look for "Statement Date" line
  for (const line of lines) {
    if (line.includes('Statement Date')) {
      // Extract date from formats like "Statement Date~23/04/2025" or "Statement Date~|~23/04/2025"
      const match = line.match(/Statement Date.*?(\d{2}\/\d{2}\/\d{4})/);
      if (match) {
        statementDate = match[1];
      }
      break;
    }
  }

  return {
    statementDate: statementDate || 'Unknown',
    // Period will be calculated from first/last transaction dates
  };
}

/**
 * Known Indian bank patterns for auto-detection
 */
const BANK_PATTERNS = [
  { pattern: /(?:^|[\s_~|,])HDFC(?:[\s_~|,]|$)/i, name: 'HDFC' },
  { pattern: /(?:^|[\s_~|,])ICICI(?:[\s_~|,]|$)/i, name: 'ICICI' },
  { pattern: /(?:^|[\s_~|,])SBI(?:[\s_~|,]|$)/i, name: 'SBI' },
  { pattern: /(?:^|[\s_~|,])AXIS(?:[\s_~|,]|$)/i, name: 'Axis' },
  { pattern: /(?:^|[\s_~|,])KOTAK(?:[\s_~|,]|$)/i, name: 'Kotak' },
  { pattern: /(?:^|[\s_~|,])CITI(?:[\s_~|,]|$)/i, name: 'Citi' },
  { pattern: /(?:^|[\s_~|,])(?:AMEX|AMERICAN\s*EXPRESS)(?:[\s_~|,]|$)/i, name: 'Amex' },
  { pattern: /(?:^|[\s_~|,])RBL(?:[\s_~|,]|$)/i, name: 'RBL' },
  { pattern: /(?:^|[\s_~|,])YES\s*BANK(?:[\s_~|,]|$)/i, name: 'Yes Bank' },
  { pattern: /(?:^|[\s_~|,])IDFC\s*FIRST(?:[\s_~|,]|$)/i, name: 'IDFC First' },
  { pattern: /(?:^|[\s_~|,])INDUSIND(?:[\s_~|,]|$)/i, name: 'IndusInd' },
  { pattern: /(?:^|[\s_~|,])(?:BOB|BANK\s*OF\s*BARODA)(?:[\s_~|,]|$)/i, name: 'BOB' },
  { pattern: /(?:^|[\s_~|,])AU\s*(?:SMALL\s*FINANCE)?\s*BANK(?:[\s_~|,]|$)/i, name: 'AU' },
  { pattern: /(?:^|[\s_~|,])FEDERAL\s*BANK(?:[\s_~|,]|$)/i, name: 'Federal' },
  { pattern: /(?:^|[\s_~|,])HSBC(?:[\s_~|,]|$)/i, name: 'HSBC' },
];

/**
 * Extract card info (bank name and last 4 digits) from CSV metadata
 * @param {string} fileContent - Full CSV content
 * @param {number} headerIndex - Index of header row
 * @param {string} [fileName] - Original filename for fallback detection
 * @returns {{ bankName: string|null, cardLast4: string|null }}
 */
export function extractCardInfo(fileContent, headerIndex, fileName) {
  const lines = fileContent.split(/\r?\n/).slice(0, headerIndex);
  const metadataBlock = lines.join('\n');

  let cardLast4 = null;
  let bankName = null;

  // Look for card number line (e.g. "Card No: 4111 11XX XXXX 1234")
  for (const line of lines) {
    if (/card\s*(no|number)/i.test(line)) {
      const digits = line.match(/(\d{4})\s*$/);
      if (digits) {
        cardLast4 = digits[1];
      } else {
        // Try to find the last group of 4 digits in the line
        const allDigitGroups = line.match(/\d{4}/g);
        if (allDigitGroups && allDigitGroups.length > 0) {
          cardLast4 = allDigitGroups[allDigitGroups.length - 1];
        }
      }
      break;
    }
  }

  // Detect bank name from metadata
  for (const { pattern, name } of BANK_PATTERNS) {
    if (pattern.test(metadataBlock)) {
      bankName = name;
      break;
    }
  }

  // Fallback: check filename for bank name
  if (!bankName && fileName) {
    for (const { pattern, name } of BANK_PATTERNS) {
      if (pattern.test(fileName)) {
        bankName = name;
        break;
      }
    }
  }

  return { bankName, cardLast4 };
}

/**
 * Parse credit card CSV file content
 * @param {string} fileContent - Raw CSV file content
 * @param {string} [fileName] - Original filename for bank detection fallback
 * @returns {Promise<{ transactions: Array, cardInfo: { bankName: string|null, cardLast4: string|null }, warnings: string[] }>}
 */
export async function parseCSV(fileContent, fileName) {
  const content = fileContent.replace(/^\uFEFF/, '');
  const lines = content.split(/\r\n?|\n/);
  const { headerIndex, delimiter, columns } = findHeader(lines);
  const { data } = Papa.parse(lines.slice(headerIndex + 1).join('\n'), { delimiter, skipEmptyLines: true });

  // More cells than headers in a comma file means an unquoted "1,234.50": the columns have shifted.
  const width = delimiter === ',' ? Papa.parse(lines[headerIndex], { delimiter }).data[0].length : Infinity;
  const { transactions, warnings } = readRows(data, columns, width);
  if (transactions.length === 0) {
    throw new CsvFormatError('Found the header row, but no row below it has a readable date and amount.');
  }
  return { transactions, cardInfo: extractCardInfo(content, headerIndex, fileName), warnings };
}

/** Amount and direction of one row; throws when the cells are not readable. */
function readMoney(cell, columns) {
  if (!hasSplit(columns)) {
    const money = parseMoney(cell(columns.amount));
    const type = cell(columns.flag ?? columns.type);
    if (TYPE_CREDIT.test(type)) money.marker = 'cr';
    else if (TYPE_DEBIT.test(type)) money.marker = 'dr';
    return money;
  }
  const read = column => (/\d/.test(cell(column)) ? parseMoney(cell(column)).amount : 0);
  const debit = read(columns.debit);
  const credit = read(columns.credit);
  if (debit && credit) throw new Error('Both debit and credit are filled in');
  return { amount: debit || credit, sign: '', marker: credit ? 'cr' : 'dr' };
}

/**
 * Turn raw rows into transactions. Rows without a date and an amount (footers,
 * totals, blank lines) are ignored; rows that look like transactions but can't
 * be read are counted in a warning.
 */
function readRows(rows, columns, width) {
  const parsed = [];
  let unreadable = 0;
  for (const row of rows) {
    const cell = column => (row[column] ?? '').trim();
    const dateCell = cell(columns.date);
    if (!/\d/.test(dateCell)) continue;
    try {
      if (row.slice(width).some(extra => extra.trim())) throw new Error('Row has more cells than the header');
      const money = readMoney(cell, columns);
      if (money.amount) parsed.push({ ...money, dateCell, description: cell(columns.description) });
    } catch {
      if (looksLikeDate(dateCell)) unreadable++;
    }
  }

  // Day first (India), unless some dates only work month first and none only day first.
  const evidence = new Set(parsed.map(p => dateOrderEvidence(p.dateCell)));
  const monthFirst = evidence.has('month') && !evidence.has('day');

  const { isCredit, note } = directionRule(parsed, columns);
  const transactions = [];
  for (const p of parsed) {
    let date;
    try {
      date = parseDate(p.dateCell, monthFirst);
    } catch {
      if (looksLikeDate(p.dateCell)) unreadable++;
      continue;
    }
    const credit = isCredit(p);
    transactions.push({
      date, // ISO format: YYYY-MM-DD
      amount: p.amount,
      description: p.description,
      isCredit: credit,
      type: credit ? 'Credit' : 'Debit',
    });
  }

  const warnings = note ? [note] : [];
  if (unreadable) warnings.push(`${unreadable} row${unreadable === 1 ? '' : 's'} could not be read and ${unreadable === 1 ? 'was' : 'were'} skipped.`);
  return { transactions, warnings };
}

const looksLikeDate = text => /^\d{1,4}[-/. ]?(\d{1,2}|[a-z]{3,9})[-/. ,]*\d{2,4}\b/i.test(text);

/**
 * Decide which rows are credits. A Cr/Dr marker always wins. Without one the sign
 * decides: negative is a credit, unless most amounts are negative (then spending is).
 * Anything inferred rather than stated by the file comes back as a note for the user.
 */
function directionRule(rows, columns) {
  const marked = rows.some(r => r.marker);
  const unmarked = rows.filter(r => !r.marker);
  const minus = unmarked.filter(r => r.sign === '-').length;
  const plus = unmarked.filter(r => r.sign === '+').length;

  let creditSign = '-';
  let note = null;
  if (minus > unmarked.length / 2) {
    creditSign = null; // spending is negative, everything else came in
    note = 'Most amounts are negative, so negative amounts were counted as spending and the rest as credits.';
  } else if (!minus && plus && plus < unmarked.length) {
    creditSign = '+';
    note = 'Amounts marked + were counted as credits.';
  } else if (!minus && !marked && columns.flag === undefined) {
    note = 'This file does not mark credits, so every row was counted as spending.';
  }
  return {
    isCredit: r => (r.marker ? r.marker === 'cr' : creditSign ? r.sign === creditSign : r.sign !== '-'),
    note,
  };
}
