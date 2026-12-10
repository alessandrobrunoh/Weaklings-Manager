/**
 * Parser for pasted Albion guild logs (silver bank log and siphoned energy log).
 *
 * Two inputs are accepted and told apart by their first non-space character:
 * - JSON (`[` or `{`): an array of rows, an object with a `rows` array, or one row object.
 *   A row is an object with `Date`, `Player`, `Reason` and `Amount` (any letter case;
 *   `occurred_at`, `player_name` and `timestamp` are accepted too) or a
 *   `[date, player, reason, amount]` array.
 * - Rows (anything else): one row per line, as the game copies them. Fields are separated by
 *   tabs, semicolons or commas (detected from the first line, in that order of preference),
 *   may be wrapped in double quotes (`""` escapes a quote), and an optional header line can
 *   reorder the columns.
 *
 * Every function here is pure; callers translate the error codes for display.
 */
import { parsePastedJson } from './pasted-json';

export type AlbionLogFormat = 'json' | 'rows';

/** Export column names, also used as the `detail` of a `missing` error. */
export type AlbionLogField = 'Date' | 'Player' | 'Reason' | 'Amount';

export interface AlbionLogRow {
  /** 1-based line number (rows) or array position (JSON) the row came from. */
  position: number;
  /** UTC timestamp, `YYYY-MM-DD HH:MM:SS`. */
  date: string;
  player: string;
  reason: string;
  /** Signed amount as a plain decimal string without separators, e.g. `-7414881`. */
  amount: string;
}

export type AlbionLogRowErrorCode =
  | 'columns'
  | 'notRow'
  | 'missing'
  | 'date'
  | 'amount'
  | 'zeroAmount'
  | 'playerLength'
  | 'reasonLength';

export interface AlbionLogRowError {
  /** Same numbering as `AlbionLogRow.position`. */
  position: number;
  code: AlbionLogRowErrorCode;
  /**
   * `columns`: the number of fields found; `missing`: the field name; `date`/`amount`: the
   * offending text. Absent for the other codes.
   */
  detail?: string;
}

export type AlbionLogFatal = 'invalidJson' | 'notArray' | 'tooManyRows';

export interface AlbionLogParseResult {
  /** `null` while the text is empty. */
  format: AlbionLogFormat | null;
  rows: AlbionLogRow[];
  errors: AlbionLogRowError[];
  /** A problem with the whole text; `rows` and `errors` are empty unless it is `tooManyRows`. */
  fatal: AlbionLogFatal | null;
  /** Rows found, valid or not (header and blank lines excluded). */
  total: number;
  /** The `maxRows` option, for the `tooManyRows` message. */
  maxRows: number | null;
}

export interface AlbionLogParseOptions {
  /** Rows one import may hold; more makes the result `tooManyRows`. */
  maxRows?: number;
  /** Longest accepted player name, in characters. Default 64. */
  maxPlayerLength?: number;
  /** Longest accepted reason, in characters. Default 255. */
  maxReasonLength?: number;
}

type Separator = '\t' | ';' | ',';
type RawRow = Partial<Record<'date' | 'player' | 'reason' | 'amount', unknown>>;
type ColumnKey = keyof RawRow;

const FIELD_NAMES: Record<ColumnKey, AlbionLogField> = {
  date: 'Date',
  player: 'Player',
  reason: 'Reason',
  amount: 'Amount',
};

/** Accepted spellings of each column, compared after lowercasing and removing non-letters. */
const COLUMN_ALIASES: Record<ColumnKey, readonly string[]> = {
  date: ['date', 'occurredat', 'timestamp', 'datetime'],
  player: ['player', 'playername'],
  reason: ['reason'],
  amount: ['amount'],
};

const COLUMN_ORDER: readonly ColumnKey[] = ['date', 'player', 'reason', 'amount'];

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z]/g, '');
}

function columnFor(name: string): ColumnKey | null {
  const normalized = normalizeName(name);
  for (const key of COLUMN_ORDER) {
    if (COLUMN_ALIASES[key].includes(normalized)) {
      return key;
    }
  }
  return null;
}

/** `json` when the first non-space character is `[` or `{`, `rows` otherwise, `null` if empty. */
export function detectAlbionLogFormat(text: string): AlbionLogFormat | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.startsWith('[') || trimmed.startsWith('{') ? 'json' : 'rows';
}

/**
 * Normalizes an Albion amount to a plain signed decimal string, or `null` when it is not a number.
 *
 * Accepts thousand separators (`7,414,881`, `7.414.881`, `7 414 881`, `7'414'881`), a decimal
 * part with either mark (`1,234.5`, `1.234,5`, `12,5`) and the Unicode minus sign. A single
 * separator followed by exactly three digits (`1,234`, `1.234`) is read as thousands, because
 * Albion amounts are whole numbers.
 */
export function parseAlbionAmount(value: unknown): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return null;
    }
    const text = String(value);
    return /^-?\d+(\.\d+)?$/.test(text) ? canonicalDecimal(text.startsWith('-') ? '-' : '', text.replace(/^-/, '')) : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  let text = value.replace(/[\s'’_]/g, '').replace(/−/g, '-');
  let sign = '';
  if (text.startsWith('-') || text.startsWith('+')) {
    sign = text.startsWith('-') ? '-' : '';
    text = text.slice(1);
  }
  let digits: string | null = null;
  if (/^\d+$/.test(text)) {
    digits = text;
  } else if (/^[1-9]\d{0,2}(,\d{3})+$/.test(text)) {
    digits = text.replace(/,/g, '');
  } else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(text)) {
    digits = text.replace(/\./g, '');
  } else if (/^[1-9]\d{0,2}(,\d{3})+\.\d+$/.test(text)) {
    digits = text.replace(/,/g, '');
  } else if (/^[1-9]\d{0,2}(\.\d{3})+,\d+$/.test(text)) {
    digits = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+[.,]\d+$/.test(text)) {
    digits = text.replace(',', '.');
  }
  return digits === null ? null : canonicalDecimal(sign, digits);
}

/** `digits` is `\d+(\.\d+)?`; drops leading and trailing zeros and the sign of zero. */
function canonicalDecimal(sign: string, digits: string): string {
  const [integerPart, fractionPart = ''] = digits.split('.');
  const integer = integerPart.replace(/^0+(?=\d)/, '');
  const fraction = fractionPart.replace(/0+$/, '');
  const body = fraction ? `${integer}.${fraction}` : integer;
  return sign === '-' && body !== '0' ? `-${body}` : body;
}

const DATE_PATTERN =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Normalizes a log timestamp to UTC `YYYY-MM-DD HH:MM:SS`, or `null` when it is not a real date.
 *
 * Albion writes `2026-11-16 23:10:00` in UTC with no zone; `T` instead of the space, missing
 * seconds, fractional seconds, `/` between date parts and an explicit `Z` or `±HH:MM` offset are
 * accepted too (an offset is converted to UTC).
 */
export function normalizeAlbionDate(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = DATE_PATTERN.exec(value.trim());
  if (!match) {
    return null;
  }
  const [, year, month, day, hour, minute, second = '0', zone] = match;
  const parts = [year, month, day, hour, minute, second].map(Number);
  const [y, mo, d, h, mi, s] = parts;
  const utc = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const sameFields =
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === mo - 1 &&
    utc.getUTCDate() === d &&
    utc.getUTCHours() === h &&
    utc.getUTCMinutes() === mi &&
    utc.getUTCSeconds() === s;
  if (!sameFields) {
    return null;
  }
  let time = utc.getTime();
  if (zone && zone.toUpperCase() !== 'Z') {
    const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (!offset) {
      return null;
    }
    const minutes = Number(offset[2]) * 60 + Number(offset[3]);
    time -= (offset[1] === '-' ? -1 : 1) * minutes * 60_000;
  }
  return new Date(time).toISOString().slice(0, 19).replace('T', ' ');
}

/** `YYYY-MM-DD HH:MM:SS` (UTC) → RFC 3339 `YYYY-MM-DDTHH:MM:SSZ`. */
export function albionDateToIso(date: string): string {
  return `${date.replace(' ', 'T')}Z`;
}

/** Tab beats semicolon beats comma; only separators outside double quotes count. */
export function detectSeparator(line: string): Separator {
  const counts: Record<Separator, number> = { '\t': 0, ';': 0, ',': 0 };
  let quoted = false;
  for (const character of line) {
    if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && (character === '\t' || character === ';' || character === ',')) {
      counts[character] += 1;
    }
  }
  if (counts['\t'] > 0) {
    return '\t';
  }
  return counts[';'] > 0 ? ';' : ',';
}

/**
 * Splits one line into trimmed fields. A field that starts with `"` runs to the closing quote,
 * separators included, and `""` inside it is one literal quote.
 */
export function splitDelimitedLine(line: string, separator: Separator): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  let started = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character !== '"') {
        field += character;
      } else if (line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = false;
      }
      continue;
    }
    if (character === separator) {
      fields.push(field.trim());
      field = '';
      started = false;
      continue;
    }
    if (character === '"' && !started) {
      quoted = true;
      started = true;
      field = '';
      continue;
    }
    if (character.trim() !== '') {
      started = true;
    }
    field += character;
  }
  fields.push(field.trim());
  return fields;
}

/** Column positions when every column name is present in the line, else `null`. */
function headerColumns(fields: readonly string[]): Record<ColumnKey, number> | null {
  const columns: Partial<Record<ColumnKey, number>> = {};
  fields.forEach((field, index) => {
    const key = columnFor(field);
    if (key && columns[key] === undefined) {
      columns[key] = index;
    }
  });
  return COLUMN_ORDER.every((key) => columns[key] !== undefined)
    ? (columns as Record<ColumnKey, number>)
    : null;
}

const POSITIONAL: Record<ColumnKey, number> = { date: 0, player: 1, reason: 2, amount: 3 };

/** Trimmed text of a string or finite number cell; `null` when empty or of another type. */
function cellText(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  return null;
}

function buildRow(
  position: number,
  raw: RawRow,
  options: Required<Omit<AlbionLogParseOptions, 'maxRows'>>,
): AlbionLogRow | AlbionLogRowError {
  for (const key of COLUMN_ORDER) {
    if (cellText(raw[key]) === null) {
      return { position, code: 'missing', detail: FIELD_NAMES[key] };
    }
  }
  const dateText = cellText(raw.date) ?? '';
  const date = normalizeAlbionDate(dateText);
  if (!date) {
    return { position, code: 'date', detail: dateText };
  }
  const amount = parseAlbionAmount(raw.amount);
  if (amount === null) {
    return { position, code: 'amount', detail: cellText(raw.amount) ?? '' };
  }
  if (amount === '0') {
    return { position, code: 'zeroAmount' };
  }
  const player = cellText(raw.player) ?? '';
  if ([...player].length > options.maxPlayerLength) {
    return { position, code: 'playerLength' };
  }
  const reason = cellText(raw.reason) ?? '';
  if ([...reason].length > options.maxReasonLength) {
    return { position, code: 'reasonLength' };
  }
  return { position, date, player, reason, amount };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Maps an object's keys onto the four columns, ignoring letter case and punctuation. */
function rawFromObject(record: Record<string, unknown>): RawRow {
  const raw: RawRow = {};
  for (const [name, value] of Object.entries(record)) {
    const key = columnFor(name);
    if (key && raw[key] === undefined) {
      raw[key] = value;
    }
  }
  return raw;
}

/** Positional `[date, player, reason, amount]`; numbers are kept for the amount only. */
function rawFromArray(values: readonly unknown[]): RawRow {
  return { date: values[0], player: values[1], reason: values[2], amount: values[3] };
}

function jsonItems(value: unknown): unknown[] | null {
  if (Array.isArray(value)) {
    return value;
  }
  if (!isRecord(value)) {
    return null;
  }
  const rowsKey = Object.keys(value).find((name) => normalizeName(name) === 'rows');
  if (rowsKey !== undefined) {
    const rows = value[rowsKey];
    return Array.isArray(rows) ? rows : null;
  }
  return Object.keys(value).some((name) => columnFor(name) !== null) ? [value] : null;
}

function emptyResult(format: AlbionLogFormat | null, maxRows: number | null): AlbionLogParseResult {
  return { format, rows: [], errors: [], fatal: null, total: 0, maxRows };
}

function collect(
  result: AlbionLogParseResult,
  built: AlbionLogRow | AlbionLogRowError,
): void {
  result.total += 1;
  if ('code' in built) {
    result.errors.push(built);
  } else {
    result.rows.push(built);
  }
}

function parseJson(
  text: string,
  options: Required<Omit<AlbionLogParseOptions, 'maxRows'>>,
  maxRows: number | null,
): AlbionLogParseResult {
  const result = emptyResult('json', maxRows);
  let parsed: unknown;
  try {
    parsed = parsePastedJson(text);
  } catch {
    return { ...result, fatal: 'invalidJson' };
  }
  const items = jsonItems(parsed);
  if (!items) {
    return { ...result, fatal: 'notArray' };
  }
  items.forEach((item, index) => {
    const position = index + 1;
    if (isRecord(item)) {
      collect(result, buildRow(position, rawFromObject(item), options));
    } else if (Array.isArray(item)) {
      collect(result, buildRow(position, rawFromArray(item), options));
    } else {
      collect(result, { position, code: 'notRow' });
    }
  });
  return result;
}

function parseRows(
  text: string,
  options: Required<Omit<AlbionLogParseOptions, 'maxRows'>>,
  maxRows: number | null,
): AlbionLogParseResult {
  const result = emptyResult('rows', maxRows);
  const lines = text.split(/\r\n|\n|\r/);
  let separator: Separator | null = null;
  let layout: Record<ColumnKey, number> = POSITIONAL;
  let seenData = false;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) {
      continue;
    }
    const lineSeparator: Separator = separator ?? detectSeparator(line);
    separator = lineSeparator;
    const fields = splitDelimitedLine(line, lineSeparator);
    const header = headerColumns(fields);
    if (header) {
      // A header is only honoured before the first row; a repeated one (two pastes) is skipped.
      if (!seenData) {
        layout = header;
      }
      continue;
    }
    seenData = true;
    const position = index + 1;
    while (fields.length > 0 && fields[fields.length - 1] === '') {
      fields.pop();
    }
    const width = Math.max(...COLUMN_ORDER.map((key) => layout[key])) + 1;
    if (fields.length < width) {
      collect(result, { position, code: 'columns', detail: String(fields.length) });
      continue;
    }
    const raw: RawRow = {};
    for (const key of COLUMN_ORDER) {
      raw[key] = fields[layout[key]];
    }
    // `2026-11-16 23:10:00,Galvdon,Withdrawal,-7,414,881`: an unquoted grouped amount in the last
    // column of a comma-separated line spills into extra fields, so glue them back.
    if (lineSeparator === ',' && layout.amount === width - 1 && fields.length > width) {
      raw.amount = fields.slice(layout.amount).join(',');
    }
    collect(result, buildRow(position, raw, options));
  }
  return result;
}

/** Detects the format of `text` and parses every row, collecting per-row errors. */
export function parseAlbionLog(text: string, options: AlbionLogParseOptions = {}): AlbionLogParseResult {
  const maxRows = options.maxRows ?? null;
  const format = detectAlbionLogFormat(text);
  if (!format) {
    return emptyResult(null, maxRows);
  }
  const rowOptions = {
    maxPlayerLength: options.maxPlayerLength ?? 64,
    maxReasonLength: options.maxReasonLength ?? 255,
  };
  const result =
    format === 'json' ? parseJson(text.trim(), rowOptions, maxRows) : parseRows(text, rowOptions, maxRows);
  if (!result.fatal && maxRows !== null && result.total > maxRows) {
    return { ...result, fatal: 'tooManyRows' };
  }
  return result;
}

/** True when the result can be submitted: no fatal problem, no row errors and at least one row. */
export function isAlbionLogReady(result: AlbionLogParseResult): boolean {
  return !result.fatal && result.errors.length === 0 && result.rows.length > 0;
}
