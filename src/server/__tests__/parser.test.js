import { describe, it, expect } from 'vitest';
import { parseCSV, CsvFormatError, extractStatementMetadata, extractCardInfo } from '../parser.js';
import { readFileSync } from 'fs';
import path from 'path';

describe('parseCSV', () => {
  it('should parse valid credit card CSV', async () => {
    const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_valid.csv');
    const content = readFileSync(csvPath, 'utf-8');

    const result = await parseCSV(content);

    expect(result).toHaveProperty('transactions');
    expect(result).toHaveProperty('cardInfo');
    expect(result.transactions).toBeInstanceOf(Array);
    expect(result.transactions.length).toBeGreaterThan(0);
    expect(result.transactions[0]).toHaveProperty('date');
    expect(result.transactions[0]).toHaveProperty('amount');
    expect(result.transactions[0]).toHaveProperty('description');
    expect(result.transactions[0]).toHaveProperty('isCredit');
    expect(result.transactions[0]).toHaveProperty('type');
  });

  it('should skip first 25 metadata rows', async () => {
    const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_valid.csv');
    const content = readFileSync(csvPath, 'utf-8');
    const lines = content.split('\n');

    // Verify file has metadata rows
    expect(lines[0]).toContain('Name~|~');

    const { transactions } = await parseCSV(content);

    // Results should not include metadata
    expect(transactions.some(tx => tx.description && tx.description.includes('Name~|~'))).toBe(false);
  });

  it('should handle ~|~ delimiter correctly', async () => {
    const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_valid.csv');
    const content = readFileSync(csvPath, 'utf-8');

    const { transactions } = await parseCSV(content);

    // Should parse multiple columns separated by ~|~
    expect(transactions[0].description).not.toContain('~|~');
    expect(transactions[0].amount).toBeTypeOf('number');
  });

  it('should validate required columns (AMT, DATE)', async () => {
    const invalidCSV = 'Invalid~|~Data\nNo~|~Columns';

    await expect(parseCSV(invalidCSV)).rejects.toThrow('Could not find a header row with date, description and amount columns');
  });

  it('should filter out invalid transactions', async () => {
    const csvWithInvalid = `
${Array(25).fill('metadata~|~row').join('\n')}
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Valid Store~|~100.50~|~~|~10
Domestic~|~Test~|~invalid-date~|~Invalid Date~|~200.00~|~~|~20
Domestic~|~Test~|~26/12/2025~|~Another Valid~|~not-a-number~|~~|~15
    `.trim();

    const { transactions } = await parseCSV(csvWithInvalid);

    // Should only include valid transaction
    expect(transactions.length).toBe(1);
    expect(transactions[0].amount).toBe(100.50);
  });

  it('should correctly identify credits vs debits', async () => {
    const csvWithCreditsDebits = `
${Array(25).fill('metadata~|~row').join('\n')}
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Debit Transaction~|~100.50~|~~|~10
Domestic~|~Test~|~26/12/2025~|~Credit Transaction~|~50.00~|~Cr~|~5
    `.trim();

    const { transactions } = await parseCSV(csvWithCreditsDebits);

    expect(transactions.length).toBe(2);

    const debit = transactions.find(tx => tx.description === 'Debit Transaction');
    const credit = transactions.find(tx => tx.description === 'Credit Transaction');

    expect(debit.isCredit).toBe(false);
    expect(debit.type).toBe('Debit');

    expect(credit.isCredit).toBe(true);
    expect(credit.type).toBe('Credit');
  });

  it('should handle empty CSV gracefully', async () => {
    const emptyCSV = '';
    await expect(parseCSV(emptyCSV)).rejects.toThrow();
  });

  it('should handle CSV with only metadata rows', async () => {
    const metadataOnly = Array(30).fill('metadata~|~row').join('\n');
    await expect(parseCSV(metadataOnly)).rejects.toThrow();
  });

  it('should parse dates in DD/MM/YYYY format', async () => {
    const csvWithDate = `
${Array(25).fill('metadata~|~row').join('\n')}
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~15/06/2025~|~Test Store~|~100.50~|~~|~10
    `.trim();

    const { transactions } = await parseCSV(csvWithDate);

    // Verify date is parsed and in ISO format
    expect(transactions[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(transactions[0].date).toContain('2025-06');
  });

  it('should parse amounts with commas', async () => {
    const csvWithCommas = `
${Array(25).fill('metadata~|~row').join('\n')}
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Test Store~|~1,234.56~|~~|~10
    `.trim();

    const { transactions } = await parseCSV(csvWithCommas);

    expect(transactions[0].amount).toBe(1234.56);
  });

  it('should handle Windows line endings (\\r\\n)', async () => {
    const csvWithWindowsEndings = [
      ...Array(25).fill('metadata~|~row'),
      'Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS',
      'Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~~|~10'
    ].join('\r\n');

    const { transactions } = await parseCSV(csvWithWindowsEndings);

    expect(transactions.length).toBe(1);
    expect(transactions[0].amount).toBe(100.50);
  });

  it('should handle Unix line endings (\\n)', async () => {
    const csvWithUnixEndings = [
      ...Array(25).fill('metadata~|~row'),
      'Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS',
      'Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~~|~10'
    ].join('\n');

    const { transactions } = await parseCSV(csvWithUnixEndings);

    expect(transactions.length).toBe(1);
    expect(transactions[0].amount).toBe(100.50);
  });

  it('should skip rows with missing required fields', async () => {
    const csvWithMissing = `
${Array(25).fill('metadata~|~row').join('\n')}
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Valid~|~100.50~|~~|~10
Domestic~|~Test~|~~|~Missing Date~|~50.00~|~~|~5
Domestic~|~Test~|~26/12/2025~|~Missing Amount~|~~|~~|~5
    `.trim();

    const { transactions } = await parseCSV(csvWithMissing);

    expect(transactions.length).toBe(1);
    expect(transactions[0].description).toBe('Valid');
  });

  it('should reject CSV with no valid transactions', async () => {
    const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_invalid.csv');
    const content = readFileSync(csvPath, 'utf-8');

    await expect(parseCSV(content)).rejects.toThrow();
  });

  it('should handle malformed CSV and filter invalid rows', async () => {
    const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_malformed.csv');
    const content = readFileSync(csvPath, 'utf-8');

    // Should reject because all transactions are invalid
    await expect(parseCSV(content)).rejects.toThrow();
  });

  it('should trim whitespace from fields', async () => {
    const csvWithWhitespace = `
Statement Date~|~15/06/2025
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~  15/06/2025  ~|~  Test Store  ~|~  100.50  ~|~~|~10
    `.trim();

    const { transactions } = await parseCSV(csvWithWhitespace);

    // Verify whitespace is trimmed
    expect(transactions[0].date).toMatch(/^\d{4}-06-\d{2}$/);
    expect(transactions[0].amount).toBe(100.50);
    expect(transactions[0].description).toBe('Test Store');
  });

  describe('Auto-detection features', () => {
    it('should auto-detect ~|~ delimiter', async () => {
      const csvWithPipeDelimiter = `
Name~|~John Doe
Account~|~1234567890
Statement Date~|~23/04/2025
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~~|~10
      `.trim();

      const { transactions } = await parseCSV(csvWithPipeDelimiter);

      expect(transactions.length).toBe(1);
      expect(transactions[0].amount).toBe(100.50);
      expect(transactions[0].description).toBe('Test Store');
    });

    it('should auto-detect ~ delimiter (new format)', async () => {
      const csvWithTildeDelimiter = `
Name~John Doe
Account~1234567890
Statement Date~23/04/2025
Transaction type~Customer~DATE~Description~AMT~Debit / Credit
Domestic~Test~25/12/2025~Test Store~100.50~
      `.trim();

      const { transactions } = await parseCSV(csvWithTildeDelimiter);

      expect(transactions.length).toBe(1);
      expect(transactions[0].amount).toBe(100.50);
      expect(transactions[0].description).toBe('Test Store');
    });

    it('should dynamically find header row regardless of position', async () => {
      // Header at line 3 (index 3)
      const csvWithEarlyHeader = `
Name~|~John Doe
Account~|~1234567890
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~~|~10
      `.trim();

      const { transactions } = await parseCSV(csvWithEarlyHeader);
      expect(transactions.length).toBe(1);

      // Header at line 26 (index 26)
      const csvWithLateHeader = `
${Array(25).fill('metadata~|~row').join('\n')}
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~26/12/2025~|~Another Store~|~200.00~|~~|~20
      `.trim();

      const result2 = await parseCSV(csvWithLateHeader);
      expect(result2.transactions.length).toBe(1);
      expect(result2.transactions[0].amount).toBe(200.00);
    });

    it('should handle both "Debit /Credit" and "Debit / Credit" column names', async () => {
      // Old format: "Debit /Credit" (no space before slash)
      const csvOldFormat = `
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Debit TX~|~100.00~|~~|~10
Domestic~|~Test~|~26/12/2025~|~Credit TX~|~50.00~|~Cr~|~5
      `.trim();

      const result1 = await parseCSV(csvOldFormat);
      expect(result1.transactions.length).toBe(2);
      expect(result1.transactions[0].isCredit).toBe(false);
      expect(result1.transactions[1].isCredit).toBe(true);

      // New format: "Debit / Credit" (space before slash)
      const csvNewFormat = `
Transaction type~Customer~DATE~Description~AMT~Debit / Credit
Domestic~Test~25/12/2025~Debit TX~100.00~
Domestic~Test~26/12/2025~Credit TX~50.00~Cr
      `.trim();

      const result2 = await parseCSV(csvNewFormat);
      expect(result2.transactions.length).toBe(2);
      expect(result2.transactions[0].isCredit).toBe(false);
      expect(result2.transactions[1].isCredit).toBe(true);
    });

    it('should throw error when header row is not found', async () => {
      const csvWithoutHeader = `
Name~|~John Doe
Account~|~1234567890
Transaction~|~Some data
      `.trim();

      await expect(parseCSV(csvWithoutHeader)).rejects.toThrow(
        'Could not find a header row with date, description and amount columns'
      );
    });

    it('should match header names case-insensitively', async () => {
      const csvMixedCase = `
Name~|~John Doe
Transaction type~|~Customer~|~Date~|~description~|~Amt~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~Cr~|~10
      `.trim();

      const { transactions } = await parseCSV(csvMixedCase);
      expect(transactions).toEqual([
        { date: '2025-12-25', amount: 100.5, description: 'Test Store', isCredit: true, type: 'Credit' },
      ]);
    });

    it('should skip footer rows like "Closing Balance"', async () => {
      const csvWithFooter = `
Statement Date~|~23/04/2025
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Valid TX~|~100.50~|~~|~10
~|~~|~~|~Closing Balance~|~1,234.56~|~~|~
      `.trim();

      const { transactions } = await parseCSV(csvWithFooter);

      // Should only include valid transaction, not the footer row
      expect(transactions.length).toBe(1);
      expect(transactions[0].description).toBe('Valid TX');
      expect(transactions[0].amount).toBe(100.50);
    });
  });

  // Made-up layouts that exercise the parser. None of them is a copy of a real bank's file.
  describe('Generic CSV layouts (synthetic)', () => {
    const rows = async csv => (await parseCSV(csv)).transactions.map(t => [t.date, t.description, t.amount, t.type]);
    const SHOP = ['2025-04-23', 'SHOP', 1234.5, 'Debit'];
    const REFUND = ['2025-04-24', 'REFUND', 100, 'Credit'];

    it.each([[','], [';'], ['\t'], ['|'], ['~'], ['~|~']])('reads %j as the delimiter', async d => {
      const csv = [['Date', 'Description', 'Amount', 'Dr/Cr'], ['23/04/2025', 'SHOP', '"1,234.50"', 'Dr'], ['24/04/2025', 'REFUND', '100', 'Cr']]
        .map(r => r.join(d)).join('\n');
      expect(await rows(csv)).toEqual([SHOP, REFUND]);
    });

    it('handles a BOM, metadata rows, quoted delimiters and footers', async () => {
      const csv = '\uFEFFName,TEST USER\r\nCard Number,XXXX XXXX XXXX 1234,\r\nStatement Date,30/04/2025\r\nTotal Amount Due,"5,000.00"\r\n\r\n' +
        '"Transaction Date","Details","Amount (in Rs.)"\r\n"23/04/2025","SHOP, ""MAIN"" ROAD","1,234.50 Dr"\r\n"24/04/2025","REFUND","100.00 Cr"\r\n,Total,"1,334.50"\r\n';
      const { transactions, cardInfo, warnings } = await parseCSV(csv, 'x.csv');
      expect(transactions.map(t => [t.date, t.description, t.amount, t.type])).toEqual([
        ['2025-04-23', 'SHOP, "MAIN" ROAD', 1234.5, 'Debit'], REFUND,
      ]);
      expect(cardInfo.cardLast4).toBe('1234');
      expect(warnings).toEqual([]);
    });

    it('reads separate debit and credit columns', async () => {
      expect(await rows('Date,Narration,Debit Amount,Credit Amount,Balance\n23/04/2025,SHOP,"1,234.50",,9\n24/04/2025,REFUND,-,100.00,9'))
        .toEqual([SHOP, REFUND]);
    });

    it('prefers the transaction date and the rupee amount', async () => {
      expect(await rows('Posting Date,Transaction Date,Description,Amount,Amount (INR),Type\n25/04/2025,23/04/2025,SHOP,14.50,"1,234.50",Debit\n26/04/2025,24/04/2025,REFUND,1,100,Credit'))
        .toEqual([SHOP, REFUND]);
    });

    it('reads currency symbols, negatives and parentheses as credits', async () => {
      const csv = 'Date,Merchant,Amount\n23/04/2025,SHOP,"₹1,234.50"\n23/04/2025,SHOP,"Rs. 1,234.50"\n24/04/2025,REFUND,-₹100\n24/04/2025,REFUND,(100.00)\n23/04/2025,SHOP,"INR 1,234.50"';
      expect(await rows(csv)).toEqual([SHOP, SHOP, REFUND, REFUND, SHOP]);
      expect((await parseCSV(csv)).warnings).toEqual([]);
    });

    it('says so when it has to infer which rows are credits', async () => {
      const h = 'Date,Description,Amount\n';
      const negativeSpend = await parseCSV(`${h}23/04/2025,A,-10\n24/04/2025,B,-20\n25/04/2025,PAY,30`);
      expect(negativeSpend.transactions.map(t => t.type)).toEqual(['Debit', 'Debit', 'Credit']);
      expect(negativeSpend.warnings[0]).toMatch(/Most amounts are negative/);
      const plus = await parseCSV(`${h}23/04/2025,A,10\n25/04/2025,PAY,+ 30`);
      expect(plus.transactions.map(t => t.type)).toEqual(['Debit', 'Credit']);
      expect(plus.warnings[0]).toMatch(/marked \+/);
      const plain = await parseCSV(`${h}23/04/2025,A,10`);
      expect(plain.warnings[0]).toMatch(/does not mark credits/);
    });

    it('is day-first unless the dates in the file prove month-first', async () => {
      const dates = async (...d) => (await rows(`Date,Description,Amount,Dr/Cr\n${d.map(x => `${x},A,1,Dr`).join('\n')}`)).map(r => r[0]);
      expect(await dates('05/06/2025')).toEqual(['2025-06-05']);
      expect(await dates('05/06/2025', '25/06/2025')).toEqual(['2025-06-05', '2025-06-25']);
      expect(await dates('05/06/2025', '05/25/2025')).toEqual(['2025-05-06', '2025-05-25']);
      // Contradiction: stay day-first and skip what doesn't fit.
      expect(await dates('05/06/2025', '25/06/2025', '06/25/2025')).toEqual(['2025-06-05', '2025-06-25']);
    });

    it('warns about rows it skips, including shifted columns from an unquoted comma', async () => {
      const { transactions, warnings } = await parseCSV('Date,Description,Amount,Dr/Cr\n23/04/2025,A,1,234.50,Dr\n23/04/2025,B,$5,Dr\n24/04/2025,C,7,Dr');
      expect(transactions.map(t => t.description)).toEqual(['C']);
      expect(warnings).toEqual(['2 rows could not be read and were skipped.']);
    });

    it.each([
      ['a foreign currency amount', 'Date,Description,Amount (USD)\n23/04/2025,A,1'],
      ['no description', 'Date,Amount\n23/04/2025,1'],
      ['an amount plus a lone credit column', 'Date,Description,Amount,Credit\n23/04/2025,A,1,'],
      ['two identical amount columns', 'Date,Description,Amount,Amount\n23/04/2025,A,1,2'],
    ])('refuses %s and names the columns', async (_, csv) => {
      const error = await parseCSV(csv).catch(e => e);
      expect(error).toBeInstanceOf(CsvFormatError);
      expect(error.message).toContain(`Closest row has: ${csv.split('\n')[0].replaceAll(',', ', ')}.`);
    });
  });

  describe('extractStatementMetadata', () => {
    it('should extract statement date from metadata section', () => {
      const fileContent = `
Name~|~John Doe
Account~|~1234567890
Statement Date~|~23/04/2025
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~~|~10
      `.trim();

      const headerIndex = 3; // "Transaction type" row
      const metadata = extractStatementMetadata(fileContent, headerIndex);

      expect(metadata.statementDate).toBe('23/04/2025');
    });

    it('should handle new format statement date', () => {
      const fileContent = `
Name~John Doe
Account~1234567890
Statement Date~23/04/2025
Transaction type~Customer~DATE~Description~AMT~Debit / Credit
Domestic~Test~25/12/2025~Test Store~100.50~
      `.trim();

      const headerIndex = 3;
      const metadata = extractStatementMetadata(fileContent, headerIndex);

      expect(metadata.statementDate).toBe('23/04/2025');
    });

    it('should return "Unknown" when statement date not found', () => {
      const fileContent = `
Name~|~John Doe
Account~|~1234567890
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit~|~REWARDS
Domestic~|~Test~|~25/12/2025~|~Test Store~|~100.50~|~~|~10
      `.trim();

      const headerIndex = 2;
      const metadata = extractStatementMetadata(fileContent, headerIndex);

      expect(metadata.statementDate).toBe('Unknown');
    });

    it('should handle different date formats in statement date line', () => {
      const fileContent = `
Name~|~John Doe
Statement Date~|~01/01/2025
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit
      `.trim();

      const headerIndex = 2;
      const metadata = extractStatementMetadata(fileContent, headerIndex);

      expect(metadata.statementDate).toBe('01/01/2025');
    });
  });

  describe('extractCardInfo', () => {
    it('should extract card last 4 digits from Card No line', () => {
      const content = `
Name~|~John Doe
Card No: 4111 11XX XXXX 1234
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit
      `.trim();

      const result = extractCardInfo(content, 2);
      expect(result.cardLast4).toBe('1234');
    });

    it('should detect HDFC bank from metadata', () => {
      const content = `
Name~|~John Doe
HDFC Bank Credit Card Statement
Card No: 4111 11XX XXXX 5678
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit
      `.trim();

      const result = extractCardInfo(content, 3);
      expect(result.bankName).toBe('HDFC');
      expect(result.cardLast4).toBe('5678');
    });

    it('should detect bank name from filename as fallback', () => {
      const content = `
Name~|~John Doe
Card No: 4111 11XX XXXX 9999
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit
      `.trim();

      const result = extractCardInfo(content, 2, 'ICICI_statement_Jan2025.csv');
      expect(result.bankName).toBe('ICICI');
      expect(result.cardLast4).toBe('9999');
    });

    it('should return null when card info not found', () => {
      const content = `
Name~|~John Doe
Account~|~1234567890
Transaction type~|~Customer~|~DATE~|~Description~|~AMT~|~Debit /Credit
      `.trim();

      const result = extractCardInfo(content, 2);
      expect(result.bankName).toBeNull();
      expect(result.cardLast4).toBeNull();
    });

    it('should extract card info from sample_valid.csv fixture', () => {
      const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_valid.csv');
      const content = readFileSync(csvPath, 'utf-8');
      // Find header index manually
      const lines = content.split(/\r?\n/);
      const headerIndex = lines.findIndex(l => l.toUpperCase().includes('DATE') && l.toUpperCase().includes('AMT'));

      const result = extractCardInfo(content, headerIndex);
      expect(result.cardLast4).toBe('1111');
    });

    it('should return cardInfo from parseCSV result', async () => {
      const csvPath = path.join(process.cwd(), 'tests/fixtures/sample_valid.csv');
      const content = readFileSync(csvPath, 'utf-8');

      const result = await parseCSV(content);
      expect(result.cardInfo).toBeDefined();
      expect(result.cardInfo.cardLast4).toBe('1111');
    });
  });
});
