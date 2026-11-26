export const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  // Spreadsheet applications may execute untrusted text beginning with formula
  // operators, including when whitespace/control characters precede the operator.
  // Keep numeric values numeric, but force suspicious strings to text.
  const safeText = typeof value === 'string' && /^[\s\x00-\x20]*[=+\-@]/.test(text)
    ? "'" + text
    : text;
  return '"' + safeText.replace(/"/g, '""') + '"';
};
