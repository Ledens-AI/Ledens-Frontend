// Horario de visitas. La disponibilidad REAL la define y aplica Cal.com (ver
// INMUEBLES.md); este módulo solo la comprueba al recibir una reserva, para avisar
// al equipo si Cal.com estuviera mal configurado. No ofrece huecos a nadie.
export const VISIT_TZ = 'Europe/Madrid';
export const VISIT_MINUTES = 30;
// Lunes–viernes 17:00–19:00 · sábados 10:00–14:00 · domingos cerrado.
const WINDOWS = { 1: [17, 19], 2: [17, 19], 3: [17, 19], 4: [17, 19], 5: [17, 19], 6: [10, 14] };

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: VISIT_TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const DAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Día de la semana (0 = domingo) y minutos desde las 00:00, en hora de Madrid. */
export function madridParts(date) {
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { day: DAYS[p.weekday], minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** ¿La visita [start, end] cabe en el horario de visitas (hora de Madrid)? */
export function isWithinVisitHours(start, end) {
  const s = madridParts(start);
  const e = madridParts(end);
  const w = WINDOWS[s.day];
  if (!w || s.day !== e.day) return false;
  return s.minutes >= w[0] * 60 && e.minutes <= w[1] * 60 && end - start === VISIT_MINUTES * 60_000;
}
