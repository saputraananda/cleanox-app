const DATE_TIME_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?$/;

/** Parse a datetime-local value (WIB) into a Date and its MySQL DATETIME string. */
export function parseWorkDateTime(value, label, now = new Date()) {
  const match = DATE_TIME_PATTERN.exec(String(value || ''));
  const date = match ? new Date(`${match[1]}T${match[2]}:00+07:00`) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new Error(`${label} wajib diisi (tanggal dan jam)`);
  }
  if (date > now) {
    throw new Error(`${label} tidak boleh di masa depan`);
  }
  return { date, sql: `${match[1]} ${match[2]}:00` };
}

export function parseAdminWorkTime({ started_at: startedValue, completed_at: completedValue } = {}, now = new Date()) {
  const started = parseWorkDateTime(startedValue, 'Jam mulai', now);
  const completed = parseWorkDateTime(completedValue, 'Jam selesai', now);
  if (completed.date <= started.date) {
    throw new Error('Jam selesai harus sesudah jam mulai');
  }
  return { startedAt: started.sql, completedAt: completed.sql };
}
