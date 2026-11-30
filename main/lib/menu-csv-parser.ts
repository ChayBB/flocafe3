const MAX_CSV_BYTES = 100_000;
const MAX_CSV_ROWS = 10_000;
const MAX_CSV_COLUMNS = 64;
const MAX_CSV_CELL_LENGTH = 10_000;

export class CsvImportError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'CsvImportError';
  }
}

// ─── CSV helpers ─────────────────────────────────────────────────────────────

export function parseCSV(text: string): string[][] {
  if (typeof text !== 'string') throw new CsvImportError('CSV data must be a string');
  if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
    throw new CsvImportError(`CSV exceeds the ${MAX_CSV_BYTES}-byte size limit`);
  }
  // Strip a single leading UTF-8 BOM from Excel/Sheets exports after byte bounds check.
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;

  const rows: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let lineNumber = 1;

  const append = (value: string) => {
    field += value;
    if (field.length > MAX_CSV_CELL_LENGTH) {
      throw new CsvImportError(
        `CSV cell on row ${lineNumber} exceeds the ${MAX_CSV_CELL_LENGTH}-character length limit`,
      );
    }
  };

  const pushField = () => {
    if (fields.length >= MAX_CSV_COLUMNS) {
      throw new CsvImportError(`CSV row ${lineNumber} exceeds the ${MAX_CSV_COLUMNS}-cell limit`);
    }
    fields.push(field);
    field = '';
  };

  const pushRow = () => {
    pushField();
    if (fields.some((value) => value.trim())) {
      rows.push(fields);
      if (rows.length > MAX_CSV_ROWS) {
        throw new CsvImportError(`CSV exceeds the ${MAX_CSV_ROWS}-row limit`);
      }
    }
    fields = [];
    field = '';
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];

    if (inQuotes) {
      if (char === '"' && source[i + 1] === '"') {
        append('"');
        i++;
      } else if (char === '"') {
        inQuotes = false;
        afterClosingQuote = true;
      } else {
        append(char);
        if (char === '\n') lineNumber++;
        else if (char === '\r') {
          if (source[i + 1] === '\n') {
            append('\n');
            i++;
          }
          lineNumber++;
        }
      }
      continue;
    }

    if (afterClosingQuote) {
      if (char === ',') {
        pushField();
        afterClosingQuote = false;
      } else if (char === '\n' || char === '\r') {
        pushRow();
        if (char === '\r' && source[i + 1] === '\n') i++;
        lineNumber++;
        afterClosingQuote = false;
      } else {
        throw new CsvImportError(
          `Malformed CSV: unexpected character after closing quote on row ${lineNumber}`,
        );
      }
      continue;
    }

    if (char === '"') {
      if (field.length !== 0) {
        throw new CsvImportError(`Malformed CSV: unexpected quote on row ${lineNumber}`);
      }
      inQuotes = true;
    } else if (char === ',') {
      pushField();
    } else if (char === '\n' || char === '\r') {
      pushRow();
      if (char === '\r' && source[i + 1] === '\n') i++;
      lineNumber++;
    } else {
      append(char);
    }
  }

  if (inQuotes) {
    throw new CsvImportError(`Malformed CSV: unterminated quoted field on row ${lineNumber}`);
  }
  if (field.length > 0 || fields.length > 0 || afterClosingQuote) pushRow();

  return rows;
}
